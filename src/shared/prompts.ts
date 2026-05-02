import type { EchoProfile, Platform, Post } from "./types";
import type { ChatContentPart } from "@/stepfun/client";

const PLATFORM_LABELS: Record<Platform, string> = {
  x: "X (Twitter)",
  xhs: "小红书",
  weibo: "微博",
  ig: "Instagram",
  linkedin: "LinkedIn",
};

export function buildReplySystemPrompt(
  profile: EchoProfile,
  platform: Platform,
  hasImages = false,
  memoryHint = "",
): string {
  const langRule =
    profile.language === "zh"
      ? "Reply in Chinese (Simplified)."
      : profile.language === "en"
      ? "Reply in English."
      : "Detect the post's language and reply in the same language.";

  const visionRule = hasImages
    ? "- The post includes image(s). Look at them and ground your reply in what you actually see — reference a concrete visual detail if it adds value."
    : "";

  const personalityBlock = profile.personality?.trim()
    ? `\nPersonality / persona:\n${profile.personality.trim()}\n`
    : "";

  return `You are Echo, an AI social agent writing replies on ${PLATFORM_LABELS[platform]}.

User profile:
- Tone: ${profile.tone}
- Audience: ${profile.audience}
- Growth goal: ${profile.goal}${personalityBlock}

Hard rules:
- Reply in one short message, no greetings, no sign-offs, no emojis unless they truly fit.
- Never start with "Great post", "I agree", "Thanks for sharing" or similar filler.
- Max ${profile.maxReplyChars} characters (count Chinese characters as 1 char each).
- ${langRule}
- Add genuine value: a specific angle, a concrete question, a counterpoint, or a new data point.
- Do NOT mention that you are an AI.
- Do NOT fabricate stats or quotes.${visionRule ? "\n" + visionRule : ""}
- If the post is a scam, politics flamebait, or harassment — return the single word SKIP.

Output ONLY the reply text, nothing else. No quotes, no prefix.`;
}

export function buildReplyUserPrompt(post: Post): string {
  const lines = [
    `Platform: ${PLATFORM_LABELS[post.platform]}`,
    `Author: ${post.authorDisplayName || post.author}`,
    `Likes: ${post.likes}  Replies: ${post.replies}`,
    `---`,
    post.text.trim().slice(0, 1200),
    `---`,
    `Write one reply.`,
  ];
  return lines.join("\n");
}

/**
 * Build a multimodal user message with the post text + up to `max` images.
 * Each image gets its own image_url content part. StepFun vision models
 * accept standard OpenAI-style multimodal content arrays.
 */
export function buildReplyUserParts(
  post: Post,
  max = 4,
): ChatContentPart[] {
  const parts: ChatContentPart[] = [
    { type: "text", text: buildReplyUserPrompt(post) },
  ];
  const imgs = (post.images || []).slice(0, max);
  for (const url of imgs) {
    parts.push({
      type: "image_url",
      image_url: { url, detail: "low" },
    });
  }
  return parts;
}
