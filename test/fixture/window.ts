/** The sign-in window as the user sees and uses it, in api-anything's own browser or an attached one. */
import type { Page } from "playwright-core";
import { openBrowser } from "../../src/browser.js";
import { profileDir } from "../../src/heal.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The window's tab, once it shows a page whose address holds `part` and the page has loaded: what the user does
 * from here on is told from what the load itself set, by the window's first look at the jar after it.
 */
export async function windowTab(part: string): Promise<Page> {
  for (const end = performance.now() + 30_000; performance.now() < end; await sleep(50)) {
    const ctx = await openBrowser({ profileDir: profileDir(), headless: false });
    const page = ctx.pages().find((p) => p.url().includes(part));
    if (page) {
      await page.waitForLoadState("domcontentloaded");
      await jarRead(page);
      return page;
    }
  }
  throw new Error(`no window showed ${part}`);
}

/** Resolves once the window has read the jar, by a read that started after this was called. */
export async function jarRead(page: Page): Promise<void> {
  const ctx = page.context();
  const real = ctx.cookies;
  try {
    await new Promise<void>((done, failed) => {
      ctx.cookies = async (...a) => {
        const read = await real.apply(ctx, a);
        setImmediate(done); // after the window has taken the answer
        return read;
      };
      setTimeout(() => failed(new Error("the window read no cookies for 10 s")), 10_000).unref();
    });
  } finally {
    ctx.cookies = real;
  }
}

/** The user closes the window's tab, once the window has read the jar after what they did. */
export async function userCloses(page: Page): Promise<void> {
  await jarRead(page);
  await page.close({ runBeforeUnload: true });
}
