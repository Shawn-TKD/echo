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
 * Instagram web adapter.
 *
 * IG's DOM is aggressively hashed, but a few things stay stable across
 * redesigns:
 *   • Feed items wrap in <article role="presentation">
 *   • Every post card has an <a href="/{user}/p/{shortcode}/"> that links to
 *     the permalink. The shortcode (alnum, usually 11 chars) is our id.
 *   • Comment and like buttons are SVGs with aria-label "Comment", "Like"
 *   • The comment composer is a <textarea aria-label="Add a comment…"> whose
 *     matching "Post" submit button appears when there's text.
 *   • Follow button is a plain <button> whose text === "Follow" (not yet
 *     followed) or "Following" (already).
 *
 * Instagram rate-limits interactions hard, so treat send/like/follow as
 * best-effort; a failing click is not necessarily a bug.
 */

const POST_HREF_RE = /\/(?:p|reel)\/([A-Za-z0-9_-]{5,})\//;

function feedArticles(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>('article[role="presentation"], article'),
  );
}

function extractShortcode(article: HTMLElement): string | null {
  const anchors = Array.from(article.querySelectorAll<HTMLAnchorElement>("a[href]"));
  for (const a of anchors) {
    const m = (a.getAttribute("href") || "").match(POST_HREF_RE);
    if (m) return m[1];
  }
  return null;
}

function extractAuthor(article: HTMLElement): string {
  // Author link is typically the first /username/ anchor that is NOT a post
  // or hashtag link.
  const anchors = Array.from(article.querySelectorAll<HTMLAnchorElement>("a[href]"));
  for (const a of anchors) {
    const href = a.getAttribute("href") || "";
    if (POST_HREF_RE.test(href)) continue;
    const m = href.match(/^\/([a-zA-Z0-9_.]+)\/?$/);
    if (m) {
      const txt = (a.innerText || "").trim();
      if (txt) return txt;
      return m[1];
    }
  }
  return "";
}

function extractText(article: HTMLElement): string {
  // IG shows caption inside a <span dir="auto"> nested below a <h1>/header.
  // Heuristic: collect all dir="auto" spans, join them, strip the username
  // prefix the caller already has.
  const spans = Array.from(
    article.querySelectorAll<HTMLElement>('span[dir="auto"], h1, h2'),
  );
  let best = "";
  for (const s of spans) {
    const t = (s.innerText || "").trim();
    if (t.length > best.length && t.length < 2000) best = t;
  }
  return best;
}

function extractLikes(article: HTMLElement): number {
  // "N likes" or "Liked by X and others". We pull the first number we see in
  // a button/section near like controls.
  const section =
    article.querySelector<HTMLElement>('section a[href$="/liked_by/"]') ||
    article.querySelector<HTMLElement>("section");
  const txt = (section?.innerText || "").trim();
  const m = txt.match(/([\d,.]+)\s*(?:likes?|赞)/i);
  if (m) return parseEngagementCount(m[1]);
  // fallback: any number near a "likes" hint
  const m2 = txt.match(/^([\d,.]+)/);
  return m2 ? parseEngagementCount(m2[1]) : 0;
}

export const igAdapter: PlatformAdapter = {
  platform: "ig",

  matches() {
    return /(^|\.)instagram\.com$/.test(location.hostname);
  },

  collect(): Post[] {
    const out: Post[] = [];
    const seen = new Set<string>();
    for (const article of feedArticles()) {
      const id = extractShortcode(article);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const text = extractText(article);
      if (!text) continue;
      const author = extractAuthor(article);
      out.push({
        id,
        platform: "ig",
        author,
        authorDisplayName: author,
        text,
        url: `https://www.instagram.com/p/${id}/`,
        likes: extractLikes(article),
        replies: 0,
        images: collectImages(article, [
          "profile_pic",
          "cdninstagram.com/v",
          "emoji",
        ]),
      });
    }
    try {
      console.log("[echo][ig] collected", {
        articles: feedArticles().length,
        posts: out.length,
        sample: out[0]?.text?.slice(0, 80),
      });
    } catch {}
    return out;
  },

  async submitReply(postId: string, reply: string): Promise<boolean> {
    const article = feedArticles().find((a) => extractShortcode(a) === postId);
    if (!article) return false;

    // Prefer the inline comment box inside the card. If absent, click the
    // comment icon to open a composer.
    let editor = article.querySelector<HTMLElement>(
      'textarea[aria-label*="comment" i], textarea[aria-label*="评论" i]',
    );
    if (!editor) {
      const commentIcon =
        article.querySelector<HTMLElement>('svg[aria-label="Comment"]') ||
        article.querySelector<HTMLElement>('svg[aria-label*="评论"]');
      const btn = commentIcon?.closest<HTMLElement>('button, a, [role="button"]');
      btn?.click();
      editor = await waitFor<HTMLElement>(
        () =>
          article.querySelector<HTMLElement>(
            'textarea[aria-label*="comment" i], textarea[aria-label*="评论" i]',
          ) ||
          document.querySelector<HTMLElement>(
            'textarea[aria-label*="comment" i], textarea[aria-label*="评论" i]',
          ),
        3000,
      );
    }
    if (!editor) return false;

    if (editor instanceof HTMLTextAreaElement) {
      editor.focus();
      const proto = Object.getPrototypeOf(editor);
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      setter ? setter.call(editor, reply) : (editor.value = reply);
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      setContentEditable(editor, reply);
    }
    await wait(350);

    // "Post" button — IG enables it only when there's text.
    const send = await waitFor<HTMLElement>(() => {
      const scope = editor!.closest("form, div[role='dialog'], article") || article;
      const buttons = Array.from(scope.querySelectorAll<HTMLElement>("button, div[role='button']"));
      for (const b of buttons) {
        const txt = (b.innerText || "").trim().toLowerCase();
        if (!/^(post|发布|发送|发表)$/i.test(txt)) continue;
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
    const article = feedArticles().find((a) => extractShortcode(a) === postId);
    if (!article) return false;
    const likeSvg =
      article.querySelector<HTMLElement>('svg[aria-label="Like"]') ||
      article.querySelector<HTMLElement>('svg[aria-label*="赞"]');
    const btn = likeSvg?.closest<HTMLElement>('button, [role="button"]');
    if (!btn) return false;
    btn.click();
    return true;
  },

  async follow(postId: string): Promise<boolean> {
    const article = feedArticles().find((a) => extractShortcode(a) === postId);
    if (!article) return false;
    // Follow usually lives in the card header. Skip if already "Following".
    const btns = Array.from(article.querySelectorAll<HTMLElement>("button"));
    for (const b of btns) {
      const txt = (b.innerText || "").trim();
      if (/^(Follow|关注)$/i.test(txt)) {
        b.click();
        return true;
      }
    }
    return false;
  },
};
