/**
 * Echo Bridge Server
 *
 * A lightweight Node.js HTTP server that acts as the command queue between
 * your local agent (opencode, openclaw, custom script…) and the Echo
 * Chrome extension.
 *
 * Run:  node src/index.js
 * Default port: 7777
 *
 * Endpoints:
 *   GET  /v1/next-command?secret=<token>
 *        → { id, command, payload } | 204
 *   POST /v1/result/:id
 *        → body: { secret, ok, data?, error? }
 *   POST /v1/enqueue
 *        → body: { secret, command, payload }
 *        → { id }
 *   GET  /v1/health
 *        → { ok, queueLength }
 */

import { createServer } from "node:http";
import { parse } from "node:url";

const PORT = parseInt(process.env.ECHO_BRIDGE_PORT || "7777", 10);
const HOST = process.env.ECHO_BRIDGE_HOST || "127.0.0.1";
const SECRET = process.env.ECHO_BRIDGE_SECRET || "";

const queue = [];
const results = new Map();
const MAX_QUEUE = 200;

function genId() {
  return `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function json(res, status = 200) {
  return JSON.stringify({ ok: status < 400, ...res });
}

function bad(msg) {
  return json({ error: msg }, 403);
}

const server = createServer((req, res) => {
  const parsed = parse(req.url || "", true);
  const pathname = parsed.pathname || "";

  // CORS headers so the extension (any origin) can talk to localhost.
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "content-type");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  function readBody() {
    return new Promise((resolve) => {
      let data = "";
      req.on("data", (chunk) => (data += chunk));
      req.on("end", () => {
        try {
          resolve(JSON.parse(data));
        } catch {
          resolve({});
        }
      });
    });
  }

  function checkSecret(queryOrBody) {
    const s = queryOrBody.secret || "";
    if (!SECRET) return true;
    return s === SECRET;
  }

  // GET /v1/next-command
  if (req.method === "GET" && pathname === "/v1/next-command") {
    const q = parsed.query;
    if (!checkSecret(q)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(bad("invalid_secret"));
      return;
    }
    const cmd = queue.shift();
    if (!cmd) {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(cmd));
    return;
  }

  // POST /v1/result/:id
  if (req.method === "POST" && pathname.startsWith("/v1/result/")) {
    const id = pathname.slice("/v1/result/".length);
    (async () => {
      const body = await readBody();
      if (!checkSecret(body)) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(bad("invalid_secret"));
        return;
      }
      results.set(id, {
        id,
        ok: !!body.ok,
        data: body.data,
        error: typeof body.error === "string" ? body.error : undefined,
        receivedAt: Date.now(),
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(json({ id }));
    })();
    return;
  }

  // POST /v1/enqueue
  if (req.method === "POST" && pathname === "/v1/enqueue") {
    (async () => {
      const body = await readBody();
      if (!checkSecret(body)) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(bad("invalid_secret"));
        return;
      }
      const cmd = String(body.command || "").trim();
      if (!cmd) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(json({ error: "missing_command" }, 400));
        return;
      }
      const item = {
        id: genId(),
        command: cmd,
        payload: body.payload || {},
        createdAt: Date.now(),
      };
      queue.push(item);
      if (queue.length > MAX_QUEUE) queue.shift();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(json({ id: item.id, command: item.command }));
    })();
    return;
  }

  // GET /v1/health
  if (req.method === "GET" && pathname === "/v1/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      json({
        queueLength: queue.length,
        resultsPending: results.size,
        port: PORT,
        secretConfigured: !!SECRET,
      }),
    );
    return;
  }

  // 404
  res.writeHead(404, { "content-type": "application/json" });
  res.end(json({ error: "not_found" }, 404));
});

server.listen(PORT, HOST, () => {
  console.log(`[echo-bridge] listening on http://${HOST}:${PORT}`);
  console.log(`[echo-bridge] secret: ${SECRET ? "configured" : "none (dev mode)"}`);
  console.log("");
  console.log("Usage from your agent:");
  console.log(`  curl -X POST http://${HOST}:${PORT}/v1/enqueue \\`);
  console.log(`    -H "content-type: application/json" \\`);
  console.log(`    -d '{"command":"scan","payload":{"platform":"weibo"}}'`);
  console.log("");
});
