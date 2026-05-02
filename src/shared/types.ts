// Shared types for Echo extension.

export type Platform = "x" | "xhs" | "weibo" | "ig" | "linkedin";

export interface Post {
  /** Platform-native unique id (e.g. tweet id, xhs note id, weibo mid). */
  id: string;
  platform: Platform;
  /** Author handle or display name, whichever is more stable per-platform. */
  author: string;
  authorDisplayName?: string;
  /** Plain text content of the post. */
  text: string;
  /** Full url to the post / note / weibo. */
  url: string;
  /** Lightweight engagement hints (0 if unknown). */
  likes: number;
  replies: number;
  /** Whether the post already shows user's like/follow state (best-effort). */
  liked?: boolean;
  followed?: boolean;
  /** Image URLs (http/https only) attached to the post. Best-effort per adapter. */
  images?: string[];
}

export interface ReplyDraft {
  taskId: string;
  post: Post;
  reply: string;
  createdAt: number;
}

export type TaskStatus = "pending" | "sent" | "discarded" | "failed";

export interface PendingTask {
  id: string;
  status: TaskStatus;
  /** "reply" = reply to existing post; "post" = create new original post. */
  kind: "reply" | "post";
  post: Post;
  /** For reply tasks: the draft reply text. For post tasks: the post content. */
  reply: string;
  /** Image URLs to attach (for new post tasks). */
  images?: string[];
  /** Base64 data URLs of images, fetched at creation time to avoid CORS at send time. */
  imageDataUrls?: string[];
  createdAt: number;
  sentAt?: number;
  error?: string;
  /** actions the user wants Echo to perform alongside the reply. */
  actions: {
    reply: boolean;
    like: boolean;
    follow: boolean;
  };
}

export interface EchoProfile {
  /** Tone to use when generating replies. */
  tone: string;
  /** Who are you talking to. */
  audience: string;
  /** Your growth goal / positioning. */
  goal: string;
  /** Long-form personality / persona text injected into every system prompt. */
  personality: string;
  /** Preferred reply language. */
  language: "zh" | "en" | "auto";
  /** Upper bound on reply length (characters, not tokens). */
  maxReplyChars: number;
}

export interface EchoSettings {
  stepfunApiKey: string;
  /** StepFun model id for reply generation. */
  model: string;
  /** StepFun vision model used when a post has images. */
  visionModel: string;
  /** Master switch — if off, Echo does nothing. */
  enabled: boolean;
  /** When true, switch to visionModel for posts that have images. */
  visionEnabled: boolean;
  /** Automatically perform like+follow after a reply is confirmed. */
  autoEngage: boolean;
  /** Minimum engagement (likes) a post must have to qualify. */
  minLikes: number;
  /** Upper bound on pending tasks queued at once. */
  maxQueue: number;
  /** Bridge to local agent. */
  bridgeEnabled: boolean;
  bridgeUrl: string;
  bridgeSecret: string;
}

export const DEFAULT_PROFILE: EchoProfile = {
  tone: "友善、真诚、有观点但不杠",
  audience: "对 AI、创造力、独立开发感兴趣的中文读者",
  goal: "通过高质量互动建立个人影响力",
  personality: "",
  language: "auto",
  maxReplyChars: 120,
};

export const DEFAULT_SETTINGS: EchoSettings = {
  stepfunApiKey: "",
  model: "step-3.5-flash",
  visionModel: "step-1o-vision-32k",
  enabled: false,
  visionEnabled: true,
  autoEngage: true,
  minLikes: 5,
  maxQueue: 20,
  bridgeEnabled: false,
  bridgeUrl: "http://127.0.0.1:7777",
  bridgeSecret: "",
};

// ---------- Runtime message protocol ----------
//
// sidepanel/content -> background
export type Message =
  | { type: "ECHO_PING" }
  | { type: "ECHO_SCAN_TAB"; tabId?: number }
  | { type: "ECHO_GENERATE_REPLY"; post: Post }
  | { type: "ECHO_CREATE_POST"; platform: Platform; prompt: string; includeImage: boolean }
  | { type: "ECHO_CONFIRM_TASK"; taskId: string }
  | { type: "ECHO_DISCARD_TASK"; taskId: string }
  | { type: "ECHO_REGENERATE_TASK"; taskId: string }
  | { type: "ECHO_REFRESH_STATE" }
  | { type: "ECHO_BRIDGE_TOGGLE"; enabled: boolean }
  | { type: "ECHO_GENERATE_COVER"; style: "tech" | "minimal" };

// content -> background -> content (RPC style)
export type ContentMessage =
  | { type: "ECHO_COLLECT_POSTS" }
  | { type: "ECHO_SUBMIT_REPLY"; postId: string; reply: string }
  | { type: "ECHO_SUBMIT_POST"; content: string; images?: string[] }
  | { type: "ECHO_LIKE"; postId: string }
  | { type: "ECHO_FOLLOW"; postId: string };
