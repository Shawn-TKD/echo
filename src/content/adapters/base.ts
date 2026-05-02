import type { Platform, Post } from "@/shared/types";

export interface PlatformAdapter {
  platform: Platform;
  /** Does this adapter claim the current page? */
  matches(): boolean;
  /** Collect posts visible on the current page. */
  collect(): Post[];
  /** Open reply composer, fill text, submit. Resolves to true on success. */
  submitReply(postId: string, reply: string): Promise<boolean>;
  /** Create a new original post (compose + optionally upload images). */
  submitPost?(content: string, images?: string[]): Promise<boolean>;
  /** Click the like button for the given post. */
  like(postId: string): Promise<boolean>;
  /** Follow the author of the given post. */
  follow(postId: string): Promise<boolean>;
}

export function wait(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function waitFor<T>(
  fn: () => T | null | undefined,
  timeoutMs = 4000,
  step = 100,
): Promise<T | null> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = fn();
    if (v) return v;
    await wait(step);
  }
  return null;
}

export function parseEngagementCount(raw: string | null | undefined): number {
  if (!raw) return 0;
  const s = raw.trim().toLowerCase().replace(/,/g, "");
  const m = s.match(/^([\d.]+)\s*([kmw万])?/);
  if (!m) return 0;
  const n = parseFloat(m[1]);
  if (Number.isNaN(n)) return 0;
  const unit = m[2];
  if (unit === "k") return Math.round(n * 1000);
  if (unit === "m") return Math.round(n * 1_000_000);
  if (unit === "w" || unit === "万") return Math.round(n * 10_000);
  return Math.round(n);
}

export function setContentEditable(el: HTMLElement, text: string): void {
  el.focus();
  // Use execCommand where supported — still the most reliable way to drive React editors.
  try {
    document.execCommand("selectAll", false);
    document.execCommand("insertText", false, text);
  } catch {
    el.textContent = text;
    el.dispatchEvent(new InputEvent("input", { bubbles: true }));
  }
}

/**
 * Collect http(s) image URLs from an element. Skips avatars (too small),
 * emoji/spritesheet assets, and tracking pixels. Caller supplies a list of
 * substrings that, if found in src, disqualify the image (avatar, emoji…).
 */
export function collectImages(
  root: HTMLElement,
  exclude: string[] = [],
  max = 6,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const imgs = Array.from(root.querySelectorAll<HTMLImageElement>("img"));
  for (const img of imgs) {
    const src = img.currentSrc || img.src || img.getAttribute("data-src") || "";
    if (!/^https?:\/\//i.test(src)) continue;
    if (exclude.some((x) => src.includes(x))) continue;
    // Skip tiny icons / avatars heuristically. Many CJK sites use 48px avatars.
    const w = img.naturalWidth || img.width || 0;
    if (w > 0 && w < 80) continue;
    // normalise a tiny bit — strip cache-busting query params that hurt dedup
    const key = src.split("?")[0];
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(src);
    if (out.length >= max) break;
  }
  return out;
}
