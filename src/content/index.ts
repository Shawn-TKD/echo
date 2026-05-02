import type { ContentMessage, Post } from "@/shared/types";
import type { PlatformAdapter } from "./adapters/base";
import { xAdapter } from "./adapters/x";
import { xhsAdapter } from "./adapters/xhs";
import { weiboAdapter } from "./adapters/weibo";
import { igAdapter } from "./adapters/ig";
import { linkedinAdapter } from "./adapters/linkedin";

declare global {
  interface Window {
    __echoContentLoaded__?: boolean;
  }
}

(() => {
  if (window.__echoContentLoaded__) return;
  window.__echoContentLoaded__ = true;

  const ADAPTERS: PlatformAdapter[] = [
    xAdapter,
    xhsAdapter,
    weiboAdapter,
    igAdapter,
    linkedinAdapter,
  ];
  const active: PlatformAdapter | null =
    ADAPTERS.find((a) => a.matches()) || null;

  if (!active) return;

  chrome.runtime.onMessage.addListener((raw, _sender, sendResponse) => {
    const msg = raw as ContentMessage;
    if (!msg || typeof msg !== "object") return false;

    if (msg.type === "ECHO_COLLECT_POSTS") {
      let posts: Post[] = [];
      try {
        posts = active.collect();
      } catch (e) {
        console.warn("[echo] collect failed", e);
      }
      sendResponse({ ok: true, platform: active.platform, posts });
      return true;
    }

    if (msg.type === "ECHO_SUBMIT_REPLY") {
      active
        .submitReply(msg.postId, msg.reply)
        .then((ok) => sendResponse({ ok }))
        .catch((e) => sendResponse({ ok: false, error: String(e) }));
      return true;
    }

    if (msg.type === "ECHO_SUBMIT_POST") {
      if (!active.submitPost) {
        sendResponse({ ok: false, error: "platform_not_supported" });
        return true;
      }
      active
        .submitPost(msg.content, msg.images)
        .then((ok) => sendResponse({ ok }))
        .catch((e) => sendResponse({ ok: false, error: String(e) }));
      return true;
    }

    if (msg.type === "ECHO_LIKE") {
      active
        .like(msg.postId)
        .then((ok) => sendResponse({ ok }))
        .catch((e) => sendResponse({ ok: false, error: String(e) }));
      return true;
    }

    if (msg.type === "ECHO_FOLLOW") {
      active
        .follow(msg.postId)
        .then((ok) => sendResponse({ ok }))
        .catch((e) => sendResponse({ ok: false, error: String(e) }));
      return true;
    }

    return false;
  });
})();
