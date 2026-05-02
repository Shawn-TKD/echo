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
 * LinkedIn adapter.
 *
 * LinkedIn's feed structure is unusually stable — every post is wrapped in a
 * <div data-urn="urn:li:activity:{id}"> container. We key off `data-urn` for
 * everything. Comment buttons have `aria-label="Comment"`, the composer is a
 * contenteditable div with `role="textbox"` and `aria-placeholder="Add a
 * comment…"`, and the submit button has class *comments-comment-box__submit*
 * or aria-label matching "Post comment".
 */

function postContainers(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      'div[data-urn^="urn:li:activity:"], div[data-id^="urn:li:activity:"]',
    ),
  );
}

function extractActivityId(card: HTMLElement): string | null {
  const urn = card.getAttribute("data-urn") || card.getAttribute("data-id") || "";
  const m = urn.match(/urn:li:activity:(\d+)/);
  return m ? m[1] : null;
}

function extractAuthor(card: HTMLElement): {
  handle: string;
  display: string;
} {
  // Author is the first actor link pointing to /in/{handle}/
  const actor =
    card.querySelector<HTMLAnchorElement>(
      'a[href*="/in/"][data-control-name*="actor"], .update-components-actor__meta a[href*="/in/"], a.app-aware-link[href*="/in/"]',
    ) || card.querySelector<HTMLAnchorElement>('a[href*="/in/"]');
  let handle = "";
  let display = "";
  if (actor) {
    const m = (actor.getAttribute("href") || "").match(/\/in\/([^/?#]+)/);
    if (m) handle = decodeURIComponent(m[1]);
    display = (actor.innerText || "").trim().split("\n")[0] || handle;
  }
  if (!display) {
    const nameEl = card.querySelector<HTMLElement>(
      '.update-components-actor__title, .update-components-actor__name, [class*="actor__name"]',
    );
    display = (nameEl?.innerText || "").trim();
  }
  return { handle, display: display || handle };
}

function extractText(card: HTMLElement): string {
  const el =
    card.querySelector<HTMLElement>(
      '.feed-shared-update-v2__description, .update-components-text, .feed-shared-text, [class*="update-components-text"]',
    ) || card.querySelector<HTMLElement>('[dir="ltr"]');
  return (el?.innerText || "").trim().slice(0, 2000);
}

function extractLikes(card: HTMLElement): number {
  const el =
    card.querySelector<HTMLElement>(
      '.social-details-social-counts__reactions-count, [class*="social-counts__reactions-count"], button[aria-label*="reaction" i] span',
    );
  return parseEngagementCount(el?.innerText);
}

export const linkedinAdapter: PlatformAdapter = {
  platform: "linkedin",

  matches() {
    return /(^|\.)linkedin\.com$/.test(location.hostname);
  },

  collect(): Post[] {
    const out: Post[] = [];
    const seen = new Set<string>();
    for (const card of postContainers()) {
      const id = extractActivityId(card);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const text = extractText(card);
      if (!text) continue;
      const { handle, display } = extractAuthor(card);
      out.push({
        id,
        platform: "linkedin",
        author: handle,
        authorDisplayName: display,
        text,
        url: `https://www.linkedin.com/feed/update/urn:li:activity:${id}/`,
        likes: extractLikes(card),
        replies: 0,
        images: collectImages(card, [
          "profile-displayphoto",
          "company-logo",
          "ghost_",
          "media.licdn.com/mpr/mpr",
        ]),
      });
    }
    try {
      console.log("[echo][linkedin] collected", {
        cards: postContainers().length,
        posts: out.length,
        sample: out[0]?.text?.slice(0, 80),
      });
    } catch {}
    return out;
  },

  async submitReply(postId: string, reply: string): Promise<boolean> {
    const card = postContainers().find((c) => extractActivityId(c) === postId);
    if (!card) return false;

    // Click "Comment" to open the composer if it isn't open yet.
    let editor = card.querySelector<HTMLElement>(
      '[role="textbox"][aria-placeholder*="comment" i], [role="textbox"][aria-placeholder*="评论" i]',
    );
    if (!editor) {
      const commentBtn =
        card.querySelector<HTMLElement>(
          'button[aria-label*="Comment" i]:not([aria-label*="comments" i]), button.comment-button',
        );
      commentBtn?.click();
      editor = await waitFor<HTMLElement>(
        () =>
          card.querySelector<HTMLElement>(
            '[role="textbox"][aria-placeholder*="comment" i], [role="textbox"][aria-placeholder*="评论" i]',
          ),
        3500,
      );
    }
    if (!editor) return false;

    setContentEditable(editor, reply);
    await wait(350);

    const send = await waitFor<HTMLElement>(() => {
      const candidates = Array.from(
        card.querySelectorAll<HTMLElement>(
          'button[class*="comments-comment-box__submit"], button.comments-comment-box__submit-button, button[aria-label*="Post comment" i], button[aria-label*="发布评论" i]',
        ),
      );
      for (const b of candidates) {
        if (
          b.hasAttribute("disabled") ||
          b.getAttribute("aria-disabled") === "true"
        )
          continue;
        return b;
      }
      return null;
    }, 3500);
    if (!send) return false;
    send.click();
    await wait(700);
    return true;
  },

  async like(postId: string): Promise<boolean> {
    const card = postContainers().find((c) => extractActivityId(c) === postId);
    if (!card) return false;
    const btn =
      card.querySelector<HTMLElement>(
        'button.react-button__trigger, button[aria-label*="React Like" i], button[aria-label*="Like" i]:not([aria-label*="Likes" i])',
      );
    if (!btn) return false;
    btn.click();
    return true;
  },

  async follow(postId: string): Promise<boolean> {
    const card = postContainers().find((c) => extractActivityId(c) === postId);
    if (!card) return false;
    // LinkedIn shows "+ Follow" inside the actor block for non-connections.
    const btns = Array.from(card.querySelectorAll<HTMLElement>("button"));
    for (const b of btns) {
      const label = (b.getAttribute("aria-label") || b.innerText || "").trim();
      if (/^(\+ )?Follow$|^关注$/i.test(label)) {
        b.click();
        return true;
      }
    }
    return false;
  },
};
