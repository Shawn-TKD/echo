import type { Post } from "@/shared/types";
import {
  handleConfirm,
  handleGenerate,
  handleScan,
} from "@/background/handlers";
import { getHistory, getTasks, removeTask } from "@/background/storage";

export interface BridgeCommand {
  id: string;
  command: string;
  payload: Record<string, unknown>;
}

export interface BridgeResult {
  ok: boolean;
  data?: unknown;
  error?: string;
}

const HANDLERS: Record<
  string,
  (payload: Record<string, unknown>) => Promise<BridgeResult>
> = {
  async scan(payload) {
    const platform = payload.platform as string | undefined;
    // If platform hint given, try to find a tab whose URL matches it.
    let tabId: number | undefined;
    if (platform) {
      const patterns: Record<string, string> = {
        x: "*://x.com/*",
        weibo: "*://weibo.com/*",
        ig: "*://www.instagram.com/*",
        linkedin: "*://www.linkedin.com/*",
        xhs: "*://www.xiaohongshu.com/*",
      };
      const pat = patterns[platform.toLowerCase()];
      if (pat) {
        const tabs = await chrome.tabs.query({ url: pat }).catch(() => []);
        if (tabs[0]?.id) tabId = tabs[0].id;
      }
    }
    const r = await handleScan(tabId);
    return { ok: r.ok, data: r, error: r.error };
  },

  async draft(payload) {
    const post = payload.post as Post | undefined;
    if (!post) return { ok: false, error: "missing_post" };
    const r = await handleGenerate(post);
    return { ok: r.ok, data: r, error: r.error };
  },

  async send(payload) {
    const taskId = payload.taskId as string | undefined;
    if (!taskId) return { ok: false, error: "missing_taskId" };
    const r = await handleConfirm(taskId);
    return { ok: r.ok, error: r.error };
  },

  async discard(payload) {
    const taskId = payload.taskId as string | undefined;
    if (!taskId) return { ok: false, error: "missing_taskId" };
    await removeTask(taskId);
    return { ok: true };
  },

  async tasks() {
    const tasks = await getTasks();
    return { ok: true, data: { tasks } };
  },

  async history(payload) {
    const limit = (payload.limit as number) || 20;
    const items = (await getHistory()).slice(0, limit);
    return { ok: true, data: { items } };
  },

  async post(payload) {
    const platform = payload.platform as string | undefined;
    const content = payload.content as string | undefined;
    const images = payload.images as string[] | undefined;
    if (!platform || !content)
      return { ok: false, error: "missing_platform_or_content" };

    // Post creation is platform-specific and requires a compose flow.
    // For now we return a guide the agent can follow manually.
    return {
      ok: false,
      error: "post_creation_not_yet_automated",
      data: {
        platform,
        content,
        images,
        guide: `Open ${platform} compose page, paste the content, attach images if any, and post manually.`,
      },
    };
  },
};

export async function executeCommand(cmd: BridgeCommand): Promise<BridgeResult> {
  const handler = HANDLERS[cmd.command];
  if (!handler) {
    return { ok: false, error: `unknown_command: ${cmd.command}` };
  }
  try {
    return await handler(cmd.payload);
  } catch (e) {
    return {
      ok: false,
      error: (e as Error)?.message || "handler_exception",
    };
  }
}
