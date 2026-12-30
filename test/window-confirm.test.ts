/**
 * A site that asks something with a native confirm() before it signs anyone in (issue #454), in the
 * sign-in window. Playwright answers the window's dialogs, not the person: a confirm is declined and said
 * to be, unless the person asked for the site's own to be accepted.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { after, before, describe, test } from "node:test";
import type { Page } from "playwright-core";
import { browserAvailable, closeBrowser, type DeclinedDialog } from "../src/browser.js";
import { profileDir } from "../src/heal.js";
import { declinedNote, windowAnswer, windowLogin, windowRetry } from "../src/login.js";
import { cli } from "./fixture/cli-run.js";
import { type Fixture, startFixture } from "./fixture/server.js";
import { userCloses, windowTab } from "./fixture/window.js";

const HOME = mkdtempSync(join(tmpdir(), "api-anything-window-confirm-"));
process.env.API_ANYTHING_HOME = HOME;
after(() => rmSync(HOME, { recursive: true, force: true, maxRetries: 10 }));

const ASK = "Members only. Do you agree?";

describe("a sign-in behind the site's own confirm()", {
  skip: !browserAvailable() && "no Chromium browser installed",
}, () => {
  let fx: Fixture;
  before(async () => (fx = await startFixture()));
  after(async () => {
    await closeBrowser();
    await fx.close();
  });

  /** The window on the page that asks, signed out; `act` is what the user does there before closing it. */
  async function inWindow(o: { acceptConfirms?: boolean }, act: (page: Page) => Promise<unknown>) {
    await closeBrowser();
    rmSync(profileDir(), { recursive: true, force: true, maxRetries: 10 });
    const declined: DeclinedDialog[] = [];
    const pending = windowLogin("asks", `${fx.url}/members/asks`, {
      waitForEnter: false,
      onDeclined: (d) => declined.push(d),
      ...o,
    });
    const page = await windowTab("/members/asks");
    await act(page);
    await userCloses(page);
    return { w: await pending, declined };
  }
  const submit = async (page: Page, lands: RegExp) => {
    await page.click("text=Sign in");
    await page.waitForURL(lands);
  };

  test("is declined by default: no sign-in, and the answer says what was declined and who can accept it", async () => {
    const { w, declined } = await inWindow({}, (page) => submit(page, /\/members\/asks\?declined$/));
    assert.equal(w.ok, false, JSON.stringify(w));
    assert.deepEqual(declined, [{ type: "confirm", message: ASK, origin: fx.url, ownSite: true }]);
    assert.equal(w.confirmDeclined, true);
    assert.match(!w.ok ? w.reason : "", /the window declined a confirm\(\) the site showed/);
    assert.ok(!JSON.stringify(w).includes("Members only"), "the page's own text is not in the answer");
  });

  test("is accepted with acceptConfirms, and the sign-in counts", async () => {
    const { w, declined } = await inWindow({ acceptConfirms: true }, (page) => submit(page, /\/members$/));
    assert.equal(w.ok, true, JSON.stringify(w));
    assert.deepEqual(w.ok && w.renewed, ["auth_token"]);
    assert.deepEqual(declined, []);
    assert.equal(w.confirmDeclined, undefined);
  });

  test("on the CLI: --window alone says what it declined and the flag to use, and the flag signs in", async () => {
    /** `tty`: whether a person reads stderr. The note comes as the page asks, outside the run `cli` collects. */
    const run = async (flags: string[], lands: RegExp, tty: boolean) => {
      await closeBrowser();
      rmSync(profileDir(), { recursive: true, force: true, maxRetries: 10 });
      const { stderr } = process;
      const write = stderr.write;
      const was = Object.getOwnPropertyDescriptor(stderr, "isTTY");
      let notes = "";
      Object.defineProperty(stderr, "isTTY", { value: tty, configurable: true });
      stderr.write = ((chunk: string | Uint8Array, ...rest: []) => {
        if (String(chunk).includes("declined it")) notes += chunk;
        return write.call(stderr, chunk, ...rest);
      }) as typeof write;
      try {
        const answer = cli(HOME, ["login", `${fx.url}/members/asks`, "--window", ...flags], {}, new PassThrough());
        const page = await windowTab("/members/asks");
        await submit(page, lands);
        await userCloses(page);
        return { ...(await answer), notes };
      } finally {
        stderr.write = write;
        if (was) Object.defineProperty(stderr, "isTTY", was);
        else Reflect.deleteProperty(stderr, "isTTY");
      }
    };
    const back = /\/members\/asks\?declined$/;
    const piped = await run([], back, false);
    assert.notEqual(piped.code, 0);
    assert.match(
      piped.stdout + piped.stderr,
      /ask the user to run in a terminal: api-anything login \S+ --window --accept-confirms/,
    );
    assert.match(piped.notes, /^The site showed a confirm\(\), and the window declined it\./);
    assert.ok(!(piped.stdout + piped.stderr + piped.notes).includes("Members only"), "the page is not quoted");
    const person = await run([], back, true);
    assert.match(person.notes, /^The site showed a confirm\(\) "Members only\. Do you agree\?", and the window/);
    const yes = await run(["--accept-confirms"], /\/members$/, false);
    assert.equal(yes.code, 0, yes.stderr);
    assert.equal(JSON.parse(yes.stdout).loggedIn, true);
    assert.equal(yes.notes, "");
    const alone = await cli(HOME, ["login", `${fx.url}/members/asks`, "--accept-confirms"]);
    assert.notEqual(alone.code, 0);
    assert.match(alone.stdout + alone.stderr, /--accept-confirms is for the sign-in window/);
  });

  test("acceptConfirms covers a popup of the site, and no page or frame of another site, nor a prompt", async () => {
    // the same server under another name is another site
    const other = fx.url.replace("127.0.0.1", "localhost");
    assert.notEqual(other, fx.url);
    const answers: unknown[] = [];
    const { declined } = await inWindow({ acceptConfirms: true }, async (page) => {
      answers.push(await page.evaluate(() => prompt("Your code?")));
      const popup = page.waitForEvent("popup");
      await page.evaluate((u) => void window.open(u), `${fx.url}/members`);
      answers.push(await (await popup).evaluate(() => confirm("popup")));
      const frame = await page.evaluateHandle((u) => {
        const f = document.createElement("iframe");
        f.src = u;
        const loaded = new Promise((r) => {
          f.onload = r;
        });
        document.body.append(f);
        return loaded.then(() => f);
      }, `${other}/members`);
      const inner = await frame.asElement()!.contentFrame();
      answers.push(await inner!.evaluate(() => confirm("frame")));
      await page.goto(`${other}/members`);
      answers.push(await page.evaluate(() => confirm("elsewhere")));
    });
    assert.deepEqual(answers, [null, true, false, false]);
    assert.deepEqual(
      declined.map((d) => [d.type, d.message, d.ownSite]),
      [
        ["prompt", "Your code?", true],
        // the page around it is the site's own
        ["confirm", "frame", false],
        ["confirm", "elsewhere", false],
      ],
    );
  });
});

test("the declined note shows the page's text only where a person reads it, and cleaned", () => {
  const d: DeclinedDialog = {
    type: "confirm",
    message: `Agree?\u001b[2J\r\n  now\u202e ${"x".repeat(400)}`,
    origin: "https://shop.example",
    ownSite: true,
  };
  const shown = declinedNote("shop", d, true);
  assert.match(shown, /"Agree\?\[2J now x+…"/);
  assert.doesNotMatch(shown, /[\p{Cc}\p{Cf}]/u);
  assert.ok(shown.length < 500);
  assert.match(shown, /api-anything login shop --window --accept-confirms/);
  assert.ok(!declinedNote("shop", d, false).includes("Agree"));
  // what the flag would not change is not promised
  assert.doesNotMatch(declinedNote("shop", { ...d, ownSite: false }, true), /login shop/);
  assert.doesNotMatch(declinedNote("shop", { ...d, type: "prompt" }, true), /login shop/);
});

test("the next of a declined confirm sends the person to a terminal, and nothing else does", () => {
  const command = "ask the user to run in a terminal: api-anything login shop --window --accept-confirms";
  const again = 'ask the user, then call login with mode "window" again';
  const failed = windowRetry("shop", again, true);
  assert.ok(failed.includes(command), failed);
  assert.ok(!windowRetry("shop", again).includes("--accept-confirms"));
  const w = { ok: true as const, cookies: [], renewed: [], kept: ["choice"], account: [] };
  assert.ok(windowAnswer("shop", { ...w, confirmDeclined: true }, again).next?.includes(command));
  assert.ok(!windowAnswer("shop", w, again).next?.includes("--accept-confirms"));
});
