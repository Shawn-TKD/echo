import type { ContentMessage, Message, PendingTask, Platform, Post } from "@/shared/types";
import { generateReply } from "@/agent/reply";
import { chat, generateImage } from "@/stepfun/client";
import {
  addTask,
  getHistory,
  getProfile,
  getSettings,
  getTasks,
  log,
  pushHistory,
  removeTask,
  updateTask,
} from "./storage";

// ---------- post text cleanup (strip model thinking) ----------
function cleanPost(raw: string): string {
  let t = raw.trim();
  // Strip markdown code blocks
  t = t.replace(/^```[\w]*\n?/gm, "").replace(/\n?```$/gm, "");
  // Strip common thinking prefixes
  const thinkingPatterns = [
    /^First[,.]?\s+(the user|I|let me|I need|I will|I should)/im,
    /^My role is/im,
    /^Hard rules:/im,
    /^Key elements to include:/im,
    /^Since I must/im,
    /^I need to/im,
    /^I should/im,
    /^I will/im,
    /^Let me/im,
    /^The user (specified|wants|asked)/im,
    /^As an AI/im,
    /^I can (generate|write|create)/im,
    /^I'll write/im,
    /^I must (not|write|create)/im,
    /^I have to/im,
    /^Now I need/im,
    /^To (craft|write|create)/im,
    /^Here is (my|the|a)/im,
    /^Output:/im,
    /^Post:/im,
    /^Final (post|text|output)/im,
  ];
  for (const pattern of thinkingPatterns) {
    if (pattern.test(t)) {
      // Find the first line that doesn't match thinking patterns
      const lines = t.split("\n");
      let firstRealLine = 0;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        const isThinking = thinkingPatterns.some((p) => p.test(line));
        if (!isThinking && !line.startsWith("-") && !line.startsWith("•") && !line.startsWith("*")) {
          firstRealLine = i;
          break;
        }
      }
      t = lines.slice(firstRealLine).join("\n").trim();
      break;
    }
  }
  // Collapse whitespace
  t = t.replace(/\s+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
  return t.trim();
}

// ---------- tab helpers ----------
export async function activeTab(): Promise<chrome.tabs.Tab | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab ?? null;
}

export async function sendToTab<T = unknown>(
  tabId: number,
  msg: ContentMessage,
): Promise<T | null> {
  try {
    return (await chrome.tabs.sendMessage(tabId, msg)) as T;
  } catch (e) {
    await log("warn", "tab_message_failed", { tabId, msg: msg.type, e: String(e) });
    return null;
  }
}

export async function findTabForPost(
  url: string,
): Promise<chrome.tabs.Tab | null> {
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return "";
    }
  })();
  if (!host) return null;
  const pattern = `*://${host.replace(/^www\./, "*.")}/*`;
  const tabs = await chrome.tabs.query({ url: pattern }).catch(() => []);
  if (tabs.length) return tabs[0];
  const all = await chrome.tabs.query({});
  return (
    all.find((t) => {
      try {
        return t.url && new URL(t.url).hostname.endsWith(host.replace(/^www\./, ""));
      } catch {
        return false;
      }
    }) ?? null
  );
}

// ---------- handlers ----------

export async function handleScan(
  explicitTabId?: number,
): Promise<{ ok: boolean; platform?: string; posts: Post[]; error?: string }> {
  const tab = explicitTabId
    ? await chrome.tabs.get(explicitTabId).catch(() => null)
    : await activeTab();
  if (!tab || !tab.id) return { ok: false, posts: [], error: "no_tab" };
  if (!tab.url || !/^https?:/.test(tab.url))
    return { ok: false, posts: [], error: "bad_url" };

  const pong = await sendToTab<{ ok: boolean }>(tab.id, {
    type: "ECHO_COLLECT_POSTS",
  });
  let result = pong as
    | { ok: boolean; platform?: string; posts?: Post[] }
    | null;

  if (!result) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content/index.js"],
      });
      result = await sendToTab<{
        ok: boolean;
        platform?: string;
        posts?: Post[];
      }>(tab.id, { type: "ECHO_COLLECT_POSTS" });
    } catch (e) {
      await log("error", "inject_failed", { e: String(e) });
      return { ok: false, posts: [], error: "inject_failed" };
    }
  }

  const posts = result?.posts ?? [];
  await log("info", "scan_done", {
    platform: result?.platform,
    count: posts.length,
  });
  return { ok: true, platform: result?.platform, posts };
}

export async function handleGenerate(
  post: Post,
): Promise<{ ok: boolean; task?: PendingTask; error?: string }> {
  const settings = await getSettings();
  if (!settings.enabled) return { ok: false, error: "echo_disabled" };
  if ((await getTasks()).length >= settings.maxQueue)
    return { ok: false, error: "queue_full" };
  if (post.likes > 0 && post.likes < settings.minLikes)
    return { ok: false, error: "below_min_likes" };

  const r = await generateReply(post);
  if (!r.ok || !r.reply) {
    if (r.skipped) return { ok: false, error: "skipped" };
    return { ok: false, error: r.error || "generation_failed" };
  }
  const task: PendingTask = {
    id: `task_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    status: "pending",
    kind: "reply",
    post,
    reply: r.reply,
    createdAt: Date.now(),
    actions: { reply: true, like: settings.autoEngage, follow: settings.autoEngage },
  };
  await addTask(task);
  await log("info", "reply_drafted", { postId: post.id, platform: post.platform });
  return { ok: true, task };
}

export async function handleCreatePost(
  platform: Platform,
  prompt: string,
  includeImage: boolean,
): Promise<{ ok: boolean; task?: PendingTask; error?: string; warning?: string }> {
  const settings = await getSettings();
  if (!settings.enabled) return { ok: false, error: "Echo is disabled. Turn it on in Settings." };
  if (!settings.stepfunApiKey) return { ok: false, error: "Set your StepFun API key in Settings first." };
  if ((await getTasks()).length >= settings.maxQueue)
    return { ok: false, error: `Queue is full (max ${settings.maxQueue}). Send or discard some drafts first.` };

  // Generate post text
  const profile = await getProfile();
  const personalityBlock = profile.personality?.trim()
    ? `\nPersonality / persona:\n${profile.personality.trim()}\n`
    : "";

  const sys = `You are Echo, writing a social media post on ${platform}.

User profile:
- Tone: ${profile.tone}
- Audience: ${profile.audience}
- Goal: ${profile.goal}${personalityBlock}

CRITICAL: You must return a JSON object with this exact structure:
{"thinking": "your brief analysis", "post": "the actual post text"}

Rules:
- Only output valid JSON. No markdown, no code blocks, no extra text.
- The "post" field must contain ONLY the final post text.
- Max ${profile.maxReplyChars * 2} characters.
- ${profile.language === "zh" ? "Write in Chinese (Simplified)." : profile.language === "en" ? "Write in English." : "Detect language from the topic and write in that language."}
- Do NOT mention you are an AI.
- If topic is inappropriate — return {"thinking": "", "post": "SKIP"}`;

  // ---- Step 1: Generate text first (most critical) ----
  let content = "";
  try {
    await log("info", "create_post_chat_start", { model: settings.model, prompt: prompt.slice(0, 50) });
    const r = await chat({
      apiKey: settings.stepfunApiKey,
      model: settings.model,
      messages: [
        { role: "system", content: sys },
        { role: "user", content: `Topic: ${prompt}\n\nWrite one post.` },
      ],
      temperature: 0.8,
      maxTokens: 600,
    });
    const raw = (r.content || "").trim();
    await log("info", "create_post_chat_done", {
      rawLength: raw.length,
      rawPreview: raw.slice(0, 200),
    });

    if (!raw) {
      await log("warn", "create_post_empty", {
        raw_response: r.raw,
        reasoning: r.reasoning,
        model: settings.model,
      });
      return {
        ok: false,
        error: "AI returned empty content. Try again or switch model in Settings.",
      };
    }

    // Try JSON parse first (structured output)
    content = extractPostFromResponse(raw);

    if (!content) {
      await log("warn", "create_post_parse_empty", { raw });
      return {
        ok: false,
        error: `AI response could not be parsed. Raw: ${raw.slice(0, 100)}...`,
      };
    }
    if (/^SKIP\b/i.test(content)) {
      return { ok: false, error: "Topic was flagged as inappropriate by AI." };
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await log("error", "create_post_chat_failed", { error: msg, model: settings.model });
    return { ok: false, error: `Text generation failed: ${msg}` };
  }

  // ---- Step 2: Generate image (optional, non-blocking) ----
  let imageUrl: string | undefined;
  let imageDataUrls: string[] | undefined;
  let imageWarning: string | undefined;

  if (includeImage) {
    try {
      await log("info", "image_gen_start", { prompt: prompt.slice(0, 50) });
      const img = await generateImage({
        apiKey: settings.stepfunApiKey,
        prompt: `Social media post illustration for: ${prompt}. Clean, eye-catching, suitable for ${platform}.`,
        size: "512x512",
        timeoutMs: 90_000,
      });
      imageUrl = img.url;
      await log("info", "image_gen_success", { url: imageUrl.slice(0, 50) });

      // Immediately download to base64 so content script doesn't need to fetch cross-origin later
      try {
        const res = await fetch(imageUrl);
        if (res.ok) {
          const blob = await res.blob();
          const base64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
          });
          imageDataUrls = [base64];
          await log("info", "image_cached", { size: base64.length });
        } else {
          await log("warn", "image_download_failed", { status: res.status });
          imageWarning = `Image generated but download failed (HTTP ${res.status}).`;
        }
      } catch (e) {
        await log("warn", "image_download_error", { error: String(e) });
        imageWarning = `Image generated but could not be cached locally.`;
      }
    } catch (e) {
      const errorMsg = e instanceof Error ? e.message : String(e);
      await log("error", "image_gen_failed", { error: errorMsg });
      imageWarning = `Image generation failed: ${errorMsg}. Post created without image.`;
    }
  }

  // ---- Step 3: Create task ----
  const task: PendingTask = {
    id: `task_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    status: "pending",
    kind: "post",
    post: {
      id: "new",
      platform,
      author: "",
      text: prompt,
      url: "",
      likes: 0,
      replies: 0,
    },
    reply: content,
    images: imageUrl ? [imageUrl] : undefined,
    imageDataUrls,
    createdAt: Date.now(),
    actions: { reply: true, like: false, follow: false },
  };
  await addTask(task);
  await log("info", "post_drafted", {
    platform,
    hasImage: !!imageUrl,
    hasBase64: !!imageDataUrls,
    contentLength: content.length,
  });
  return { ok: true, task, warning: imageWarning };
}

/**
 * Extract the final post text from an AI response.
 * Tries JSON first, then falls back to cleaning thinking-style text.
 */
function extractPostFromResponse(raw: string): string {
  // Try 1: direct JSON parse
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.post === "string" && parsed.post.trim()) {
      return parsed.post.trim();
    }
  } catch {
    // not JSON
  }

  // Try 2: extract JSON from within the text (model sometimes wraps in prose)
  const jsonMatch = raw.match(/\{[\s\S]*?"post"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"/);
  if (jsonMatch && jsonMatch[1]) {
    try {
      // Unescape common sequences
      const unescaped = jsonMatch[1]
        .replace(/\\"/g, '"')
        .replace(/\\n/g, "\n")
        .replace(/\\\\/g, "\\");
      if (unescaped.trim()) return unescaped.trim();
    } catch {
      // fall through
    }
  }

  // Try 3: extract from markdown code block
  const codeBlockMatch = raw.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
  if (codeBlockMatch && codeBlockMatch[1]) {
    try {
      const parsed = JSON.parse(codeBlockMatch[1]);
      if (parsed && typeof parsed.post === "string" && parsed.post.trim()) {
        return parsed.post.trim();
      }
    } catch {
      // fall through
    }
  }

  // Try 4: last resort — clean the raw text
  const cleaned = cleanPost(raw);
  if (cleaned) return cleaned;

  // Try 5: if all else fails, return the raw text truncated
  // (better to show something than nothing)
  return raw.trim().slice(0, 500);
}

export async function handleGenerateCover(
  style: "tech" | "minimal",
): Promise<{ ok: boolean; url?: string; error?: string }> {
  const settings = await getSettings();
  if (!settings.stepfunApiKey) {
    return { ok: false, error: "Set your StepFun API key in Settings first." };
  }

  const prompts: Record<"tech" | "minimal", string> = {
    tech: `A pixel art style poster for "Echo Eternity" — an AI platform for digital legacy and social media continuity. Soft gradient from dawn pink to warm gold in pixelated bands. A pixel art holographic avatar silhouette of a professional with glitch effects, their essence splitting into pixel ghosts floating upward. Knowledge particles transforming into stylized 16-bit social media icons (X bird, LinkedIn in, Weibo eye, Instagram camera). Floating pixel speech bubbles with "回声永恒" and "Your voice lives on". The word "ECHO" in chunky pixel font at top with pixelated sound wave from the O. Below: "ETERNITY · Connect · Preserve". Circuit board pattern morphing into organic vines at bottom. 16-bit pixel art, crisp edges, warm coral #FF6B6B, soft gold #FFD93D, electric cyan #00D4FF accents. Retro gaming meets modern tech branding. 1024x1024.`,
    minimal: `Ultra-minimalist poster design for "Echo" AI platform. Pure black background. A single perfect circle of sound waves rippling outward in neon cyan #00D4FF. The word "ECHO" in the center in refined geometric sans-serif font, pearl white. Subtle grid lines suggesting digital structure. Japanese zen aesthetics meets cyberpunk. Maximum negative space, sophisticated, Apple-level design minimalism. Tagline space below for "Your wisdom. Beyond time." 1024x1024, 8K quality.`,
  };

  try {
    const img = await generateImage({
      apiKey: settings.stepfunApiKey,
      prompt: prompts[style],
      size: "1024x1024",
      timeoutMs: 120_000,
    });
    await log("info", "cover_generated", { style, url: img.url.slice(0, 50) });
    return { ok: true, url: img.url };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await log("error", "cover_gen_failed", { style, error: msg });
    return { ok: false, error: msg };
  }
}

export async function handleRegenerate(
  taskId: string,
): Promise<{ ok: boolean; task?: PendingTask | null; error?: string }> {
  const tasks = await getTasks();
  const t = tasks.find((x) => x.id === taskId);
  if (!t) return { ok: false, error: "not_found" };
  const r = await generateReply(t.post);
  if (!r.ok || !r.reply) return { ok: false, error: r.error || "failed" };
  const updated = await updateTask(taskId, { reply: r.reply });
  return { ok: true, task: updated };
}

export async function handleConfirm(
  taskId: string,
): Promise<{ ok: boolean; error?: string }> {
  const tasks = await getTasks();
  const t = tasks.find((x) => x.id === taskId);
  if (!t) return { ok: false, error: "not_found" };

  let tab: chrome.tabs.Tab | null = null;
  if (t.kind === "post") {
    // For new posts, find any tab of the target platform
    const patterns: Record<string, string> = {
      x: "*://x.com/*",
      weibo: "*://weibo.com/*",
      ig: "*://www.instagram.com/*",
      linkedin: "*://www.linkedin.com/*",
      xhs: "*://www.xiaohongshu.com/*",
    };
    const pat = patterns[t.post.platform];
    if (pat) {
      const tabs = await chrome.tabs.query({ url: pat }).catch(() => []);
      tab = tabs[0] ?? null;
    }
  } else {
    tab = await findTabForPost(t.post.url);
  }
  if (!tab || !tab.id) {
    await updateTask(taskId, { status: "failed", error: "no_matching_tab" });
    return { ok: false, error: "no_matching_tab" };
  }

  // Use pre-cached base64 images if available (avoids CORS issues in content script).
  // If not cached (legacy task), try downloading now as fallback.
  let imageDataUrls = t.imageDataUrls;
  if (t.kind === "post" && !imageDataUrls && t.images && t.images.length > 0) {
    imageDataUrls = [];
    for (const url of t.images) {
      try {
        const res = await fetch(url);
        if (!res.ok) continue;
        const blob = await res.blob();
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(reader.result as string);
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
        imageDataUrls.push(base64);
      } catch (e) {
        await log("warn", "image_download_failed", { url, e: String(e) });
      }
    }
    if (imageDataUrls.length === 0) imageDataUrls = undefined;
  }

  let replyResp: { ok: boolean } = { ok: true };
  if (t.actions.reply) {
    if (t.kind === "post") {
      replyResp = (await sendToTab<{ ok: boolean }>(tab.id, {
        type: "ECHO_SUBMIT_POST",
        content: t.reply,
        images: imageDataUrls,
      })) ?? { ok: false };
    } else {
      replyResp = (await sendToTab<{ ok: boolean }>(tab.id, {
        type: "ECHO_SUBMIT_REPLY",
        postId: t.post.id,
        reply: t.reply,
      })) ?? { ok: false };
    }
  }

  if (!replyResp?.ok) {
    await updateTask(taskId, { status: "failed", error: "reply_failed" });
    return { ok: false, error: "reply_failed" };
  }

  let liked = false;
  let followed = false;
  if (t.actions.like) {
    const r = await sendToTab<{ ok: boolean }>(tab.id, {
      type: "ECHO_LIKE",
      postId: t.post.id,
    });
    liked = !!r?.ok;
  }
  if (t.actions.follow) {
    const r = await sendToTab<{ ok: boolean }>(tab.id, {
      type: "ECHO_FOLLOW",
      postId: t.post.id,
    });
    followed = !!r?.ok;
  }

  await updateTask(taskId, { status: "sent", sentAt: Date.now() });
  await pushHistory({
    id: t.id,
    postId: t.post.id,
    platform: t.post.platform,
    author: t.post.author,
    url: t.post.url,
    reply: t.reply,
    likedByEcho: liked,
    followedByEcho: followed,
    sentAt: Date.now(),
  });
  await removeTask(taskId);
  await log("info", "task_sent", { taskId, liked, followed });
  return { ok: true };
}
