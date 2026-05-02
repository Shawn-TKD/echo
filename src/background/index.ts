import type { Message } from "@/shared/types";
import {
  handleConfirm,
  handleGenerate,
  handleGenerateCover,
  handleRegenerate,
  handleScan,
} from "./handlers";
import { log, removeTask } from "./storage";
import { setupBridge, setBridgeAlarm, pollOnce } from "@/bridge";
import { handleCreatePost } from "./handlers";

// ---------- sidepanel behavior ----------
chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch(() => {});
  void log("info", "installed");
});

// ---------- message router ----------
chrome.runtime.onMessage.addListener((raw, _sender, sendResponse) => {
  const msg = raw as Message;
  if (!msg || typeof msg !== "object") return false;

  if (msg.type === "ECHO_PING") {
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === "ECHO_SCAN_TAB") {
    void handleScan(msg.tabId).then((r) => sendResponse(r));
    return true;
  }

  if (msg.type === "ECHO_GENERATE_REPLY") {
    void handleGenerate(msg.post).then((r) => sendResponse(r));
    return true;
  }

  if (msg.type === "ECHO_CREATE_POST") {
    void (async () => {
      try {
        const r = await handleCreatePost(msg.platform, msg.prompt, msg.includeImage);
        sendResponse(r);
      } catch (e) {
        const err = (e as Error)?.message || "handler_exception";
        await log("error", "create_post_handler_crash", { err });
        sendResponse({ ok: false, error: err });
      }
    })();
    return true;
  }

  if (msg.type === "ECHO_CONFIRM_TASK") {
    void handleConfirm(msg.taskId).then((r) => sendResponse(r));
    return true;
  }

  if (msg.type === "ECHO_DISCARD_TASK") {
    void removeTask(msg.taskId).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === "ECHO_REGENERATE_TASK") {
    void handleRegenerate(msg.taskId).then((r) => sendResponse(r));
    return true;
  }

  if (msg.type === "ECHO_BRIDGE_TOGGLE") {
    const toggleMsg = msg as { type: "ECHO_BRIDGE_TOGGLE"; enabled: boolean };
    const enabled = toggleMsg.enabled === true;
    void setBridgeAlarm(enabled);
    if (enabled) void pollOnce();
    sendResponse({ ok: true, enabled });
    return true;
  }

  if (msg.type === "ECHO_GENERATE_COVER") {
    void (async () => {
      try {
        const r = await handleGenerateCover(msg.style);
        sendResponse(r);
      } catch (e) {
        const err = (e as Error)?.message || "handler_exception";
        await log("error", "generate_cover_crash", { err });
        sendResponse({ ok: false, error: err });
      }
    })();
    return true;
  }

  return false;
});

// ---------- bridge ----------
setupBridge();

// Watch bridge toggle in settings and (re)create/clear alarm immediately.
chrome.storage.onChanged.addListener((changes) => {
  if ("echo.settings.v1" in changes) {
    const old = changes["echo.settings.v1"].oldValue as
      | { bridgeEnabled?: boolean }
      | undefined;
    const next = changes["echo.settings.v1"].newValue as
      | { bridgeEnabled?: boolean }
      | undefined;
    if (old?.bridgeEnabled !== next?.bridgeEnabled) {
      void setBridgeAlarm(!!next?.bridgeEnabled);
    }
  }
});

// Surface background readiness for sidepanel.
void log("info", "background_ready").then(async () => {
  const { getHistory } = await import("./storage");
  const h = await getHistory();
  await log("info", "history_size", { count: h.length });
});
