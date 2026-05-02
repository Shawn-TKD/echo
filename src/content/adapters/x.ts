import type { Post } from "@/shared/types";
import {
  parseEngagementCount,
  setContentEditable,
  wait,
  waitFor,
  collectImages,
  type PlatformAdapter,
} from "./base";

function getArticles(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>("article"));
}

function extractPostId(article: HTMLElement): string | null {
  const link = article.querySelector<HTMLAnchorElement>('a[href*="/status/"]');
  if (!link) return null;
  const m = link.href.match(/\/status\/(\d+)/);
  return m ? m[1] : null;
}

function extractAuthor(article: HTMLElement): {
  handle: string;
  display: string;
} {
  const userBlock = article.querySelector<HTMLElement>(
    '[data-testid="User-Name"]',
  );
  const handleAnchor = userBlock?.querySelector<HTMLAnchorElement>(
    'a[href^="/"][role="link"]',
  );
  let handle = "";
  if (handleAnchor) {
    const href = handleAnchor.getAttribute("href") || "";
    handle = href.replace(/^\//, "").split("/")[0];
  }
  const display = userBlock?.innerText.split("\n")[0]?.trim() || handle;
  return { handle, display };
}

function extractText(article: HTMLElement): string {
  const el = article.querySelector<HTMLElement>('[data-testid="tweetText"]');
  return el?.innerText.trim() || "";
}

function extractMetric(article: HTMLElement, testid: string): number {
  const el = article.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
  if (!el) return 0;
  const label = el.getAttribute("aria-label") || el.innerText;
  const m = label.match(/([\d.,]+[kKmM]?)/);
  return m ? parseEngagementCount(m[1]) : 0;
}

export const xAdapter: PlatformAdapter = {
  platform: "x",

  matches() {
    return /(^|\.)x\.com$|(^|\.)twitter\.com$/.test(location.hostname);
  },

  collect(): Post[] {
    const posts: Post[] = [];
    const seen = new Set<string>();
    for (const article of getArticles()) {
      const id = extractPostId(article);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const text = extractText(article);
      if (!text) continue;
      const { handle, display } = extractAuthor(article);
      posts.push({
        id,
        platform: "x",
        author: handle,
        authorDisplayName: display,
        text,
        url: `https://x.com/${handle}/status/${id}`,
        likes: extractMetric(article, "like"),
        replies: extractMetric(article, "reply"),
        images: collectImages(article, [
          "profile_images",
          "emoji",
          "abs.twimg.com",
          "card_img",
        ]),
      });
    }
    return posts;
  },

  async submitReply(postId: string, reply: string): Promise<boolean> {
    const article = getArticles().find((a) => extractPostId(a) === postId);
    if (!article) return false;
    const replyBtn = article.querySelector<HTMLElement>(
      '[data-testid="reply"]',
    );
    if (!replyBtn) return false;
    replyBtn.click();
    const editor = await waitFor<HTMLElement>(
      () =>
        document.querySelector<HTMLElement>(
          '[data-testid="tweetTextarea_0"]',
        ) ||
        document.querySelector<HTMLElement>(
          '[role="textbox"][contenteditable="true"]',
        ),
      4000,
    );
    if (!editor) return false;
    setContentEditable(editor, reply);
    await wait(300);
    const send = await waitFor<HTMLElement>(
      () => {
        const b = document.querySelector<HTMLElement>(
          '[data-testid="tweetButton"]',
        );
        if (!b) return null;
        if (b.getAttribute("aria-disabled") === "true") return null;
        return b;
      },
      4000,
    );
    if (!send) return false;
    send.click();
    await wait(1000);
    return true;
  },

  async like(postId: string): Promise<boolean> {
    const article = getArticles().find((a) => extractPostId(a) === postId);
    if (!article) return false;
    const btn = article.querySelector<HTMLElement>('[data-testid="like"]');
    if (!btn) return false;
    btn.click();
    return true;
  },

  async follow(postId: string): Promise<boolean> {
    const article = getArticles().find((a) => extractPostId(a) === postId);
    if (!article) return false;
    const followBtn = article.querySelector<HTMLElement>(
      '[data-testid$="-follow"]',
    );
    if (!followBtn) return false;
    followBtn.click();
    return true;
  },

  async submitPost(content: string, images?: string[]): Promise<boolean> {
    console.log('[echo][x] submitPost called, images:', images?.length || 0, 'first:', images?.[0]?.slice(0, 50));
    
    // 1. Open composer
    const composeBtn =
      document.querySelector<HTMLElement>('[data-testid="SideNav_NewTweet_Button"]') ||
      document.querySelector<HTMLElement>('[data-testid="FloatingActionButtons_Tweet_Button"]') ||
      document.querySelector<HTMLElement>('a[href="/compose/post"]');
    if (!composeBtn) {
      console.warn('[echo][x] No compose button found');
      return false;
    }
    composeBtn.click();
    await wait(600);

    // 2. Fill text
    const editor = await waitFor<HTMLElement>(
      () =>
        document.querySelector<HTMLElement>('[data-testid="tweetTextarea_0"]') ||
        document.querySelector<HTMLElement>('[role="textbox"][contenteditable="true"]'),
      4000,
    );
    if (!editor) {
      console.warn('[echo][x] No editor found');
      return false;
    }
    setContentEditable(editor, content);
    await wait(400);

    // 3. Upload images if provided
    if (images && images.length > 0) {
      console.log('[echo][x] Processing', images.length, 'images');

      const files: File[] = [];
      for (let i = 0; i < images.slice(0, 4).length; i++) {
        const url = images[i];
        try {
          console.log(`[echo][x] Image ${i}:`, url.slice(0, 30), url.startsWith('data:') ? '(base64)' : '(url)');
          let blob: Blob;
          if (url.startsWith('data:')) {
            blob = dataUrlToBlob(url);
            console.log(`[echo][x] Decoded base64 image ${i}, size:`, blob.size);
          } else {
            console.log(`[echo][x] Fetching image ${i}...`);
            const res = await fetch(url);
            if (!res.ok) {
              console.warn(`[echo][x] Fetch failed for image ${i}:`, res.status);
              continue;
            }
            blob = await res.blob();
            console.log(`[echo][x] Fetched image ${i}, size:`, blob.size);
          }
          const ext = blob.type?.includes('png') ? 'png' : blob.type?.includes('jpg') || blob.type?.includes('jpeg') ? 'jpg' : 'png';
          const file = new File([blob], `echo_image_${i}.${ext}`, { type: blob.type || 'image/png' });
          files.push(file);
        } catch (e) {
          console.warn(`[echo][x] Failed to process image ${i}:`, e);
        }
      }

      if (files.length === 0) {
        console.warn('[echo][x] No images could be processed');
      } else {
        // Method A: Drag & Drop onto composer (most reliable for React)
        const composer = editor.closest('div') || editor;
        const dt = new DataTransfer();
        files.forEach((f) => dt.items.add(f));

        ['dragenter', 'dragover', 'drop'].forEach((type) => {
          const ev = new DragEvent(type, {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
          });
          composer.dispatchEvent(ev);
        });
        await wait(1200);

        // Method B: Paste event fallback
        const hasMediaPreview = document.querySelector('[data-testid="tweetPhoto"]');
        if (!hasMediaPreview) {
          console.log('[echo][x] Drag did not trigger upload, trying paste');
          editor.focus();
          const pasteDt = new DataTransfer();
          files.forEach((f) => pasteDt.items.add(f));
          const pasteEvent = Object.defineProperty(
            new Event('paste', { bubbles: true, cancelable: true }),
            'clipboardData',
            { value: pasteDt }
          );
          editor.dispatchEvent(pasteEvent);
          await wait(800);
        }

        // Method C: File input fallback
        const stillNoPreview = !document.querySelector('[data-testid="tweetPhoto"]');
        if (stillNoPreview) {
          console.log('[echo][x] Paste did not trigger upload, trying file input');
          const mediaBtn =
            document.querySelector<HTMLElement>('[aria-label="Add photos or video"]') ||
            document.querySelector<HTMLElement>('[aria-label="Media"]');
          if (mediaBtn) mediaBtn.click();
          await wait(500);

          const fileInput = await waitFor<HTMLInputElement>(
            () => document.querySelector<HTMLInputElement>('input[type="file"][accept*="image"]'),
            3000,
          );
          if (fileInput) {
            const dt2 = new DataTransfer();
            files.forEach((f) => dt2.items.add(f));
            const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'files');
            if (descriptor && descriptor.set) {
              descriptor.set.call(fileInput, dt2.files);
            } else {
              (fileInput as any).files = dt2.files;
            }
            fileInput.dispatchEvent(new Event('change', { bubbles: true }));
            await wait(1000);
          }
        }
      }
    }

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

    // 4. Click send
    const send = await waitFor<HTMLElement>(
      () => {
        const b = document.querySelector<HTMLElement>('[data-testid="tweetButton"]');
        if (!b) return null;
        if (b.getAttribute('aria-disabled') === 'true') return null;
        return b;
      },
      5000,
    );
    if (!send) return false;
    send.click();
    await wait(1000);
    return true;
  },
};
