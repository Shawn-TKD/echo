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
 * Weibo adapter — works on both weibo.com (desktop) and m.weibo.cn.
 *
 * The new weibo.com uses hashed class names (e.g. `.detail_wbtext_4CRf9`) that
 * change frequently, so we stopped matching by class. Instead we anchor on a
 * stable DOM feature: every feed item contains an <a> whose href matches one
 * of the detail patterns below.
 *
 *   /u/<numeric uid>/<base62-mid>        (desktop, new layout)
 *   /n/<name>                             (author link, not the post link)
 *   /<name>/<base62-mid>                  (older layout)
 *   /status/<numeric-mid>                 (shared / reblogs)
 *   /detail/<mid>                         (explicit detail link)
 *
 * From the anchor we walk up to the nearest <article> (or a fallback ancestor
 * big enough to look like a card), then extract text / author / engagement
 * from the descendants with loose selectors.
 */

const POST_HREF_RE =
  /^(?:https?:\/\/[^/]+)?\/(?:[a-zA-Z0-9_.-]+|u\/\d+|n\/[^/]+)\/([A-Za-z0-9]{9,})(?:[/?#]|$)/;
const STATUS_HREF_RE = /\/(?:status|detail)\/([A-Za-z0-9]{9,})(?:[/?#]|$)/;

const isMobile = () => /(^|\.)weibo\.cn$/.test(location.hostname);

interface Card {
  root: HTMLElement;
  mid: string;
}

function findCards(): Card[] {
  const out: Card[] = [];
  const seen = new Set<HTMLElement>();
  const seenMid = new Set<string>();

  if (isMobile()) {
    for (const el of Array.from(
      document.querySelectorAll<HTMLElement>(".card[mid]"),
    )) {
      const mid = el.getAttribute("mid");
      if (!mid || seenMid.has(mid)) continue;
      seenMid.add(mid);
      out.push({ root: el, mid });
    }
    return out;
  }

  // Desktop: collect every <a> that looks like a post link, then climb to the
  // closest <article> ancestor. Fall back to the nearest ancestor with enough
  // height if <article> is absent.
  const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"));
  for (const a of anchors) {
    const href = a.getAttribute("href") || "";
    let mid = href.match(STATUS_HREF_RE)?.[1] || null;
    if (!mid) {
      const m = href.match(POST_HREF_RE);
      if (m && looksLikeMid(m[1])) mid = m[1];
    }
    if (!mid) continue;
    if (seenMid.has(mid)) continue;

    const card =
      a.closest<HTMLElement>("article") ||
      a.closest<HTMLElement>('[class*="Feed_body"], [class*="card-wrap"]') ||
      climbToCard(a);
    if (!card || seen.has(card)) continue;
    seen.add(card);
    seenMid.add(mid);
    out.push({ root: card, mid });
  }

  return out;
}

// base62 MIDs look like "Pq1ABcdEF"; a raw numeric id or a short slug doesn't.
function looksLikeMid(s: string): boolean {
  if (s.length < 9 || s.length > 16) return false;
  if (/^\d+$/.test(s)) return false; // numeric mids are fine in /status/, not here
  return /[A-Za-z]/.test(s) && /[0-9]/.test(s);
}

function climbToCard(el: HTMLElement): HTMLElement | null {
  let cur: HTMLElement | null = el;
  let depth = 0;
  while (cur && depth < 10) {
    if (cur.offsetHeight > 120 && cur.querySelector("img, svg")) return cur;
    cur = cur.parentElement;
    depth++;
  }
  return null;
}

function pickVisibleText(el: HTMLElement | null): string {
  if (!el) return "";
  const txt = (el as HTMLElement).innerText || el.textContent || "";
  return txt.replace(/\s+/g, " ").trim();
}

function extractText(card: HTMLElement): string {
  // Prefer long-form text nodes first, then fall back to the longest span.
  const candidates: HTMLElement[] = [];
  card
    .querySelectorAll<HTMLElement>(
      '[class*="wbText"], [class*="wbtext"], [class*="detail_wbtext"], [node-type="feed_list_content"], .txt, .weibo-text',
    )
    .forEach((el) => candidates.push(el));

  if (!candidates.length) {
    // Heuristic: biggest text block inside the card.
    card.querySelectorAll<HTMLElement>("div, span, p").forEach((el) => {
      const t = (el.innerText || "").trim();
      if (t.length > 20 && t.length < 1200) candidates.push(el);
    });
  }

  let best = "";
  for (const el of candidates) {
    const t = pickVisibleText(el);
    if (t.length > best.length) best = t;
  }
  return best.slice(0, 1500);
}

function extractAuthor(card: HTMLElement): string {
  // author name is usually an <a> whose href is /u/<id> or /n/<name>.
  const aUser = card.querySelector<HTMLAnchorElement>(
    'a[href^="/u/"], a[href^="/n/"], a[class*="head_name"], a[class*="name"]',
  );
  if (aUser) {
    const t = pickVisibleText(aUser);
    if (t) return t;
  }
  const nameEl =
    card.querySelector<HTMLElement>('[class*="head_name"]') ||
    card.querySelector<HTMLElement>('[class*="name"]');
  return pickVisibleText(nameEl);
}

function extractLikes(card: HTMLElement): number {
  // weibo exposes counts inside toolbar buttons. The like button typically has
  // an aria-label or inner text like "赞 123" or just "123".
  const toolbar =
    card.querySelector<HTMLElement>('[class*="toolbar"]') ||
    card.querySelector<HTMLElement>('[class*="Toolbar_box"]') ||
    card;
  // Prefer the last button (order: 转发 / 评论 / 赞 on desktop).
  const btns = Array.from(
    toolbar.querySelectorAll<HTMLElement>("button, [role='button'], .woo-like-main"),
  );
  if (!btns.length) return 0;
  const last = btns[btns.length - 1];
  const text = pickVisibleText(last).replace(/[^\d.kKwWmM万]/g, "");
  return parseEngagementCount(text);
}

export const weiboAdapter: PlatformAdapter = {
  platform: "weibo",

  matches() {
    return /(^|\.)weibo\.com$|(^|\.)weibo\.cn$/.test(location.hostname);
  },

  collect(): Post[] {
    const out: Post[] = [];
    const cards = findCards();
    for (const { root, mid } of cards) {
      const text = extractText(root);
      if (!text) continue;
      const author = extractAuthor(root);
      out.push({
        id: mid,
        platform: "weibo",
        author,
        authorDisplayName: author,
        text,
        url: isMobile()
          ? `https://m.weibo.cn/status/${mid}`
          : `https://weibo.com/detail/${mid}`,
        likes: extractLikes(root),
        replies: 0,
        images: collectImages(root, [
          "face.t.sinajs.cn",
          "h5.sinaimg.cn/upload/",
          "timeline_card",
          "emoticon",
          "avatar",
        ]),
      });
    }

    // Debug breadcrumb so F12 console shows what Echo saw.
    try {
      console.log("[echo][weibo] collected", {
        host: location.hostname,
        cards: cards.length,
        posts: out.length,
        sample: out[0]?.text?.slice(0, 80),
      });
    } catch {}

    return out;
  },

  async submitReply(postId: string, reply: string): Promise<boolean> {
    const card = findCards().find((c) => c.mid === postId)?.root;
    if (!card) return false;

    // Open the comment composer. On desktop, clicking the "评论" icon or the
    // 2nd toolbar button toggles an inline composer. On mobile, we need to
    // navigate to the detail page — done by our caller.
    const commentBtn =
      card.querySelector<HTMLElement>(
        '[title="评论"], [title*="评论"], [action-type="feed_list_comment"]',
      ) ||
      (card.querySelectorAll<HTMLElement>(
        '[class*="toolbar"] > div, [class*="Toolbar"] button',
      )[1] as HTMLElement | undefined);
    if (!commentBtn) return false;
    commentBtn.click();

    const editor = await waitFor<HTMLElement>(
      () =>
        document.querySelector<HTMLElement>(
          'textarea.W_input, textarea[placeholder*="评论"], [contenteditable="true"][placeholder*="评论"], [class*="Composer"] textarea, [class*="Composer"] [contenteditable="true"]',
        ),
      5000,
    );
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
    await wait(300);

    const send = await waitFor<HTMLElement>(() => {
      const candidates = Array.from(
        document.querySelectorAll<HTMLElement>(
          'a[action-type="comment_submit"], button.woo-button-primary, [class*="Composer"] button, [class*="send"], [class*="submit"]',
        ),
      );
      // pick the first visible, enabled one whose text contains 发送/评论/回复
      for (const b of candidates) {
        const txt = (b.innerText || "").trim();
        const disabled =
          b.hasAttribute("disabled") ||
          b.getAttribute("aria-disabled") === "true";
        if (disabled) continue;
        if (!/发送|评论|回复|Send|Reply/i.test(txt) && txt) continue;
        return b;
      }
      return null;
    }, 4000);
    if (!send) return false;
    send.click();
    await wait(800);
    return true;
  },

  async like(postId: string): Promise<boolean> {
    const card = findCards().find((c) => c.mid === postId)?.root;
    if (!card) return false;
    const btn =
      card.querySelector<HTMLElement>(
        '[title*="赞"], [action-type="feed_list_like"], .woo-like-main, [class*="like"] button',
      );
    if (!btn) return false;
    btn.click();
    return true;
  },

  async follow(postId: string): Promise<boolean> {
    const card = findCards().find((c) => c.mid === postId)?.root;
    if (!card) return false;
    const btn = card.querySelector<HTMLElement>(
      'a[action-type="follow"], button[class*="follow"]:not([class*="followed"])',
    );
    if (!btn) return false;
    btn.click();
    return true;
  },

  async submitPost(content: string, images?: string[]): Promise<boolean> {
    if (isMobile()) {
      console.warn('[echo][weibo] submitPost not supported on mobile web');
      return false;
    }

    // 1. Focus composer
    const composer =
      document.querySelector<HTMLElement>('.W_input') ||
      document.querySelector<HTMLElement>('textarea[placeholder*="新鲜事"]') ||
      document.querySelector<HTMLElement>('[node-type="textEl"]');
    if (!composer) {
      console.warn('[echo][weibo] No composer found');
      return false;
    }
    composer.click();
    composer.focus();
    await wait(400);

    // 2. Fill text
    if (composer instanceof HTMLTextAreaElement) {
      const proto = Object.getPrototypeOf(composer);
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      setter ? setter.call(composer, content) : (composer.value = content);
      composer.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      setContentEditable(composer, content);
    }
    await wait(400);

    // 3. Upload images
    if (images && images.length > 0) {
      const files: File[] = [];
      for (const url of images.slice(0, 9)) { // Weibo allows up to 9 images
        try {
          let blob: Blob;
          if (url.startsWith('data:')) {
            blob = dataUrlToBlob(url);
          } else {
            const res = await fetch(url);
            blob = await res.blob();
          }
          const ext = blob.type?.includes('png') ? 'png' : 'jpg';
          const file = new File([blob], `echo_image.${ext}`, { type: blob.type || 'image/png' });
          files.push(file);
        } catch (e) {
          console.warn('[echo][weibo] Failed to process image:', e);
        }
      }

      if (files.length > 0) {
        // Click media button
        const mediaBtn =
          document.querySelector<HTMLElement>('[title*="图片"]') ||
          document.querySelector<HTMLElement>('[action-type*="upload_image"]') ||
          document.querySelector<HTMLElement>('a[action-type="feed_list_upload_image"]');
        if (mediaBtn) mediaBtn.click();
        await wait(600);

        const fileInput = await waitFor<HTMLInputElement>(
          () => document.querySelector<HTMLInputElement>('input[type="file"][accept*="image"]'),
          4000,
        );
        if (fileInput) {
          const dt = new DataTransfer();
          files.forEach((f) => dt.items.add(f));
          const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'files');
          if (descriptor && descriptor.set) {
            descriptor.set.call(fileInput, dt.files);
          } else {
            (fileInput as any).files = dt.files;
          }
          fileInput.dispatchEvent(new Event('change', { bubbles: true }));
          await wait(1200);
        }
      }
    }

    // 4. Click send
    const send = await waitFor<HTMLElement>(() => {
      const candidates = Array.from(document.querySelectorAll<HTMLElement>(
        'a[action-type="feed_list_publish"], .woo-button-primary, [class*="submit"], [class*="send"]'
      ));
      for (const b of candidates) {
        const txt = (b.innerText || '').trim();
        const disabled = b.hasAttribute('disabled') || b.getAttribute('aria-disabled') === 'true';
        if (disabled) continue;
        if (/发送|发布|Send|Post/i.test(txt)) return b;
      }
      return null;
    }, 5000);
    if (!send) {
      console.warn('[echo][weibo] Send button not found');
      return false;
    }
    send.click();
    await wait(1500);
    return true;
  },
};

function dataUrlToBlob(dataUrl: string): Blob {
  const arr = dataUrl.split(',');
  const mime = arr[0].match(/:(.*?);/)?.[1] || 'image/png';
  const bstr = atob(arr[1]);
  let n = bstr.length;
  const u8arr = new Uint8Array(n);
  while (n--) {
    u8arr[n] = bstr.charCodeAt(n);
  }
  return new Blob([u8arr], { type: mime });
}
