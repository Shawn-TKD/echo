import type { Post } from "@/shared/types";
import {
  parseEngagementCount,
  setContentEditable,
  wait,
  waitFor,
  collectImages,
  type PlatformAdapter,
} from "./base";

/**
 * Xiaohongshu adapter.
 *
 * XHS renders notes in a masonry grid on the explore/home feed; each note is an
 * <a> pointing at /explore/{id}. Clicking one pops a modal. Feed items expose
 * engagement counts via .count spans next to heart/chat icons. Selectors are
 * stable enough to drive for basic automation.
 */

function noteCards(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      'section.note-item, a[href^="/explore/"][class*="cover"], a[href^="/explore/"][class*="note-link"]',
    ),
  );
}

function extractNoteId(card: HTMLElement): string | null {
  const anchor =
    card.matches('a[href^="/explore/"]') && card instanceof HTMLAnchorElement
      ? card
      : card.querySelector<HTMLAnchorElement>('a[href^="/explore/"]');
  if (!anchor) return null;
  const m = anchor.getAttribute("href")?.match(/\/explore\/([a-z0-9]+)/i);
  return m ? m[1] : null;
}

function extractTitle(card: HTMLElement): string {
  const t =
    card.querySelector<HTMLElement>(".title span, .footer .title, .title") ||
    card.querySelector<HTMLElement>("[class*='title']");
  return t?.innerText.trim() || "";
}

function extractAuthorName(card: HTMLElement): string {
  const n =
    card.querySelector<HTMLElement>(".author .name, .user .name") ||
    card.querySelector<HTMLElement>("[class*='author'] [class*='name']");
  return n?.innerText.trim() || "";
}

function extractLikes(card: HTMLElement): number {
  const el =
    card.querySelector<HTMLElement>(".like-wrapper .count, .like .count") ||
    card.querySelector<HTMLElement>("[class*='like'] [class*='count']");
  return parseEngagementCount(el?.innerText);
}

export const xhsAdapter: PlatformAdapter = {
  platform: "xhs",

  matches() {
    return /xiaohongshu\.com$/.test(location.hostname);
  },

  collect(): Post[] {
    const out: Post[] = [];
    const seen = new Set<string>();
    for (const card of noteCards()) {
      const id = extractNoteId(card);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const title = extractTitle(card);
      if (!title) continue;
      const author = extractAuthorName(card);
      out.push({
        id,
        platform: "xhs",
        author,
        authorDisplayName: author,
        text: title,
        url: `https://www.xiaohongshu.com/explore/${id}`,
        likes: extractLikes(card),
        replies: 0,
        images: collectImages(card, ["avatar", "sns-avatar"]),
      });
    }
    return out;
  },

  async submitReply(postId: string, reply: string): Promise<boolean> {
    // Open the note modal by clicking its card.
    const card = noteCards().find((c) => extractNoteId(c) === postId);
    if (!card) return false;
    const anchor =
      card instanceof HTMLAnchorElement
        ? card
        : card.querySelector<HTMLAnchorElement>('a[href^="/explore/"]');
    anchor?.click();

    // Modal opens; comment input shows up at the bottom.
    const input = await waitFor<HTMLElement>(
      () =>
        document.querySelector<HTMLElement>(
          '#content-textarea, [contenteditable="true"].content-input, [contenteditable="true"][data-tribute]',
        ),
      5000,
    );
    if (!input) return false;
    setContentEditable(input, reply);
    await wait(300);

    const send = await waitFor<HTMLElement>(
      () =>
        document.querySelector<HTMLElement>(
          'button.submit, .bottom-left-wrapper .submit, [class*="send"]:not([disabled])',
        ),
      4000,
    );
    if (!send) return false;
    send.click();
    await wait(800);
    return true;
  },

  async like(postId: string): Promise<boolean> {
    const card = noteCards().find((c) => extractNoteId(c) === postId);
    if (!card) return false;
    const btn =
      card.querySelector<HTMLElement>(".like-wrapper, [class*='like-icon']") ||
      document.querySelector<HTMLElement>(".engage-bar .like-wrapper");
    if (!btn) return false;
    btn.click();
    return true;
  },

  async follow(_postId: string): Promise<boolean> {
    // Follow button usually appears in the open note modal.
    const btn = document.querySelector<HTMLElement>(
      'button.follow, [class*="follow-btn"]:not(.followed)',
    );
    if (!btn) return false;
    btn.click();
    return true;
  },
};
