import { getSettings, log } from "@/background/storage";
import { executeCommand, type BridgeCommand, type BridgeResult } from "./commands";

const ALARM_NAME = "echo_bridge_poll";
const DEFAULT_AGENT_URL = "http://127.0.0.1:7777";

let active = false;

async function getAgentUrl(): Promise<string> {
  const s = await getSettings();
  return (s.bridgeUrl || DEFAULT_AGENT_URL).replace(/\/+$/, "");
}

async function getSecret(): Promise<string> {
  const s = await getSettings();
  return s.bridgeSecret || "";
}

async function fetchNextCommand(): Promise<BridgeCommand | null> {
  const url = await getAgentUrl();
  const secret = await getSecret();
  try {
    const res = await fetch(`${url}/v1/next-command?secret=${encodeURIComponent(secret)}`, {
      method: "GET",
      headers: { accept: "application/json" },
    });
    if (res.status === 204) return null;
    if (!res.ok) {
      await log("warn", "bridge_poll_http", { status: res.status });
      return null;
    }
    const body = (await res.json()) as { id?: string; command?: string; payload?: Record<string, unknown> };
    if (!body.id || !body.command) return null;
    return {
      id: String(body.id),
      command: String(body.command),
      payload: (body.payload || {}) as Record<string, unknown>,
    };
  } catch (e) {
    await log("warn", "bridge_poll_error", { e: String(e) });
    return null;
  }
}

async function reportResult(
  cmdId: string,
  result: BridgeResult,
): Promise<void> {
  const url = await getAgentUrl();
  const secret = await getSecret();
  try {
    await fetch(`${url}/v1/result/${encodeURIComponent(cmdId)}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({ secret, ...result }),
    });
  } catch (e) {
    await log("warn", "bridge_report_error", { cmdId, e: String(e) });
  }
}

export async function pollOnce(): Promise<void> {
  const settings = await getSettings();
  if (!settings.bridgeEnabled) return;
  // Dev mode: empty secret is fine. The server side also accepts anything
  // when SECRET env var is not set.
  if (!settings.bridgeSecret && settings.bridgeUrl !== "http://127.0.0.1:7777") {
    await log("warn", "bridge_no_secret");
    return;
  }

  const cmd = await fetchNextCommand();
  if (!cmd) return;

  await log("info", "bridge_cmd_received", { cmd: cmd.command, id: cmd.id });
  const result = await executeCommand(cmd);
  await reportResult(cmd.id, result);
  await log("info", "bridge_cmd_done", { cmd: cmd.command, id: cmd.id, ok: result.ok });
}

// Chrome alarms wake the service worker even if it goes idle.
chrome.alarms?.onAlarm?.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    void pollOnce();
  }
});

export async function setupBridge(): Promise<void> {
  if (active) return;
  active = true;

  // Initial check to create or clear the alarm based on current settings.
  const settings = await getSettings();
  await setBridgeAlarm(settings.bridgeEnabled);
}

export async function setBridgeAlarm(enabled: boolean): Promise<void> {
  if (!chrome.alarms) return;
  if (enabled) {
    await chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 }); // 30 seconds (Chrome min)
    await log("info", "bridge_alarm_set");
  } else {
    await chrome.alarms.clear(ALARM_NAME);
    await log("info", "bridge_alarm_cleared");
  }
}
