import type { Post } from "@/shared/types";
import {
  buildReplySystemPrompt,
  buildReplyUserParts,
  buildReplyUserPrompt,
} from "@/shared/prompts";
import { chat, StepFunError, type ChatMessage } from "@/stepfun/client";
import { getProfile, getSettings, log } from "@/background/storage";

export interface GeneratedReply {
  ok: boolean;
  reply?: string;
  skipped?: boolean;
  error?: string;
  /** Which model actually handled this call. Useful for debugging. */
  usedModel?: string;
  /** True if the call included image content. */
  usedVision?: boolean;
}

export async function generateReply(post: Post): Promise<GeneratedReply> {
  const settings = await getSettings();
  if (!settings.stepfunApiKey) {
    return { ok: false, error: "Set your StepFun API key in Settings first." };
  }
  const profile = await getProfile();
  const images = (post.images || []).filter((u) => /^https?:\/\//i.test(u));
  const wantVision = settings.visionEnabled && images.length > 0;

  const model = wantVision ? settings.visionModel : settings.model;
  const sys = buildReplySystemPrompt(profile, post.platform, wantVision);

  const messages: ChatMessage[] = wantVision
    ? [
        { role: "system", content: sys },
        { role: "user", content: buildReplyUserParts({ ...post, images }) },
      ]
    : [
        { role: "system", content: sys },
        { role: "user", content: buildReplyUserPrompt(post) },
      ];

  try {
    const r = await chat({
      apiKey: settings.stepfunApiKey,
      model,
      messages,
      temperature: 0.75,
      maxTokens: Math.max(200, Math.min(500, profile.maxReplyChars * 4)),
      // vision calls are heavier; give them longer wall-clock
      timeoutMs: wantVision ? 60_000 : 30_000,
    });
    const raw = (r.content || "").trim();
    if (!raw) {
      await log("warn", "stepfun_empty_reply", { model });
      return { ok: false, error: "Model returned empty content.", usedModel: model };
    }
    if (/^SKIP\b/i.test(raw)) {
      return { ok: true, skipped: true, usedModel: model, usedVision: wantVision };
    }
    const cleaned = cleanReply(raw, profile.maxReplyChars);
    return {
      ok: true,
      reply: cleaned,
      usedModel: model,
      usedVision: wantVision,
    };
  } catch (err) {
    const msg =
      err instanceof StepFunError
        ? `StepFun ${err.status}: ${err.detail}`
        : (err as Error)?.message || "unknown";
    await log("error", "stepfun_call_failed", { model, msg, hasImages: images.length });
    // If vision failed (e.g. invalid url / rate limit), transparently retry
    // text-only — better to send a slightly worse reply than to hard-fail.
    if (wantVision) {
      await log("warn", "vision_fallback_text", { reason: msg, imageCount: images.length });
      try {
        const r2 = await chat({
          apiKey: settings.stepfunApiKey,
          model: settings.model,
          messages: [
            { role: "system", content: buildReplySystemPrompt(profile, post.platform, false) },
            { role: "user", content: buildReplyUserPrompt(post) },
          ],
          temperature: 0.75,
          maxTokens: Math.max(200, Math.min(500, profile.maxReplyChars * 4)),
        });
        const raw = (r2.content || "").trim();
        if (!raw) {
          await log("warn", "fallback_text_empty", { originalError: msg });
          return { 
            ok: false, 
            error: `Vision model failed (${msg}). Text fallback also returned empty. Try disabling vision in Settings or check API quota.`, 
            usedModel: settings.model 
          };
        }
        if (/^SKIP\b/i.test(raw)) return { ok: true, skipped: true, usedModel: settings.model };
        return {
          ok: true,
          reply: cleanReply(raw, profile.maxReplyChars),
          usedModel: settings.model,
          usedVision: false,
        };
      } catch (err2) {
        const msg2 =
          err2 instanceof StepFunError
            ? `StepFun ${err2.status}: ${err2.detail}`
            : (err2 as Error)?.message || "unknown";
        await log("error", "vision_and_text_both_failed", { visionError: msg, textError: msg2 });
        return { 
          ok: false, 
          error: `Vision failed: ${msg}. Text fallback also failed: ${msg2}`, 
          usedModel: model 
        };
      }
    }
    return { ok: false, error: msg, usedModel: model };
  }
}

function cleanReply(raw: string, maxChars: number): string {
  let t = raw.trim();
  // strip surrounding quotes
  t = t.replace(/^["“"'']+|["“"'']+$/g, "");
  // collapse whitespace
  t = t.replace(/\s+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
  // hard truncate by char length (Unicode-safe enough for CJK)
  const arr = Array.from(t);
  if (arr.length > maxChars) t = arr.slice(0, maxChars).join("");
  return t.trim();
}
