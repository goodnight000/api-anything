/** What of the CLI needs Chrome, against the offline fixture site: `capture`, and the page fetch a call falls back to. */
import assert from "node:assert/strict";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { browserAvailable, closeBrowser, pageFetch } from "../src/browser.js";
import { RedirectRefused } from "../src/http.js";
import { cli } from "./fixture/cli-run.js";
import { unmatched } from "./fixture/clock.js";
import { removeDir } from "./fixture/home.js";
import { type Fixture, startFixture } from "./fixture/server.js";

let fx: Fixture;
before(async () => (fx = await startFixture()));
after(() => fx.close());

const noChrome = !browserAvailable() && "no Chromium browser installed";

describe("capture's next hint", { skip: noChrome }, () => {
  const home = mkdtempSync(join(tmpdir(), "aa-capture-"));
  after(() => removeDir(home));
  /**
   * `capture <url>`, in this process and one at a time. Its 30 s cover Chrome's start as well, and four
   * processes starting Chrome at once on new profiles can take most of that (browser-processes.test.ts starts one).
   */
  async function capture(url: string, ...flags: string[]) {
    // Chrome on Windows looks for its own default profile below USERPROFILE, and takes no DevTools when it finds none
    const r = await cli(home, ["capture", url, ...flags], { USERPROFILE: process.env.USERPROFILE });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    return JSON.parse(r.stdout);
  }
  /** The same, of a page that fetches nothing: the 2 s it is given to pass soon after it was asked for. */
  async function captureStill(url: string, ...flags: string[]) {
    let asked = false;
    const onRequest = () => {
      asked = true;
    };
    subscribe("http.server.request.start", onRequest);
    try {
      return await unmatched(capture(url, ...flags), () => asked);
    } finally {
      unsubscribe("http.server.request.start", onRequest);
    }
  }
  const signInPage = /sign-in page.*api-anything login/;
  const learn = /\badd <site> <op> --from c/;
  const alsoForm = /sign-in form.*api-anything login/;

  for (const path of ["/account", "/signin"])
    test(`'sign-in page' takes a login path and a sign-in form on it, asked for or redirected to: ${path}`, async () => {
      const { next } = await captureStill(`${fx.url}${path}`);
      assert.match(next, signInPage);
      assert.doesNotMatch(next, learn);
      assert.match(next, /api-anything inspect c\w+ \d+/, "the stop still says how to look at the page");
    });

  test("a public page that merely lives under a login-like path is learned from like any other", async () => {
    const { next } = await captureStill(`${fx.url}/docs/login`, "--example", "name=alice");
    assert.match(next, learn);
    assert.doesNotMatch(next, /sign-in/);
  });

  test("example values that no candidate returned, on a page with a sign-in form, are a stronger caveat, not a stop", async () => {
    const { next } = await captureStill(`${fx.url}/private`, "--example", "name=alice");
    assert.match(next, learn);
    assert.match(next, /none of the example values.*sign-in form.*check the example values.*api-anything login/);
    assert.doesNotMatch(next, signInPage);
  });

  test("login wording with no sign-in form on the page adds nothing to the recommendation", async () => {
    const { next } = await captureStill(`${fx.url}/notice`, "--example", "name=zelda");
    assert.match(next, learn);
    assert.doesNotMatch(next, /sign-in/);
  });

  for (const [what, path] of [
    ["a login page served in place, but no example to miss", "/private"],
    ["public data in the page's state JSON, under a login box", "/card/alice"],
    ["a public listing that sits inside the search form", "/catalog"],
    ["a redirect, to a public page with a login box", "/community"],
  ] as const)
    test(`a sign-in form with nothing to say the data is missing is said beside the recommendation: ${what}`, async () => {
      const { next } = await captureStill(`${fx.url}${path}`);
      assert.doesNotMatch(next, signInPage);
      assert.match(next, learn);
      assert.match(next, alsoForm);
    });

  test("a sign-in form with nothing to say the data is missing is said beside the recommendation: the example is in a JSON request's answer, not in the page", async () => {
    const { next } = await capture(`${fx.url}/forum/alice`, "--example", "name=alice");
    assert.doesNotMatch(next, signInPage);
    assert.match(next, learn);
    assert.match(next, alsoForm);
  });

  test("an HTTP error is a dead end when the erroring page is itself the best candidate", async () => {
    const { next } = await captureStill(`${fx.url}/no/such/page`);
    assert.match(next, /404.*URL/);
    assert.doesNotMatch(next, learn);
  });

  test("a static host's 404 fallback serving the app, which fetches the user's JSON, is no dead end", async () => {
    const out = await capture(`${fx.url}/app/alice`, "--example", "name=alice");
    assert.equal(out.candidates[0].kind, "fetch");
    assert.match(out.next, learn);
    assert.doesNotMatch(out.next, /check the URL/);
    assert.equal(out.pageStatus, 404, "the document's status is reported on its own");
  });

  test("a page with a reCAPTCHA frame from another site is not reported as blocked: the frame's document is not the page", async (t) => {
    const server: Server = createServer((req, res) => {
      const u = new URL(req.url!, "http://x");
      const port = (server.address() as AddressInfo).port;
      if (u.pathname === "/p") {
        res.writeHead(200, { "content-type": "text/html" });
        return res.end(
          `<iframe src="http://localhost:${port}/anchor"></iframe><script>fetch("/api/items?q="+new URLSearchParams(location.search).get("q"))</script>`,
        );
      }
      if (u.pathname === "/anchor") {
        res.writeHead(200, { "content-type": "text/html" });
        return res.end(
          '<div class="g-recaptcha"></div><script src="https://www.google.com/recaptcha/api.js"></script>',
        );
      }
      if (u.pathname === "/api/items") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ items: [{ name: u.searchParams.get("q") }] }));
      }
      res.writeHead(404).end();
    });
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const out = await capture(`${base}/p?q=kittens`, "--example", "q=kittens");
    assert.equal(out.blocked, undefined, JSON.stringify(out));
    assert.ok(
      out.candidates.some((c: { url: string }) => c.url.includes("/api/items")),
      JSON.stringify(out),
    );
  });
});

describe("tier 2 for someone else's spec", { skip: noChrome }, () => {
  // what execute.ts asks of pageFetch for an unreviewed candidate (`bare`) and for a hop off public addresses
  const profileDir = mkdtempSync(join(tmpdir(), "aa-tier2-"));
  after(async () => {
    await closeBrowser();
    removeDir(profileDir);
  });

  test("credentials omit sends none of the profile's cookies; the default sends them", async () => {
    // the fixture's HTML pages hand out the ct0 cookie
    await pageFetch({ origin: fx.url, url: `${fx.url}/`, method: "GET", headers: {}, profileDir });
    const sent = async (credentials?: "omit") => {
      await pageFetch({
        origin: fx.url,
        url: `${fx.url}/api/tier2-probe`,
        method: "GET",
        headers: {},
        profileDir,
        ...(credentials ? { credentials } : {}),
      });
      return fx.calls.filter((c) => c.path === "/api/tier2-probe").at(-1)?.headers.cookie;
    };
    assert.match(String(await sent()), /ct0=/);
    assert.equal(await sent("omit"), undefined);
  });

  test("an async redirect policy is awaited for each hop, and its refusal ends the fetch", async () => {
    const asked: string[] = [];
    await assert.rejects(
      pageFetch({
        origin: fx.url,
        url: `${fx.url}/community`,
        method: "GET",
        headers: {},
        profileDir,
        redirect: async (_from, status, location) => {
          asked.push(`${status} ${location}`);
          await new Promise((r) => setTimeout(r, 10));
          throw new RedirectRefused("not following it: not public");
        },
      }),
      /not public/,
    );
    assert.equal(asked.length, 1);
    assert.match(asked[0]!, /^302 .*\/forum$/);
  });
});
