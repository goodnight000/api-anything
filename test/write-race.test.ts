/**
 * Two guarded browser runs that start at the same moment: what each page's steps send is stopped, as when it runs
 * alone. Playwright never intercepts a page that is being created as its context's first route goes in, so the
 * second run's page used to send what it liked: the write it was learning, or a read's click that deletes.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { browserAvailable, closeBrowser } from "../src/browser.js";
import { capturePage } from "../src/heal.js";

const skip = !browserAvailable() && !process.env.REQUIRE_BROWSER && "no Chromium browser";
/** without the fix nearly every round sends one, but it is a race */
const ROUNDS = 4;

describe("two guarded runs at once", { skip }, () => {
  const home = mkdtempSync(join(tmpdir(), "aa-write-race-"));
  const saved = process.env.API_ANYTHING_HOME;
  let server: Server;
  let base = "";
  let sent: string[] = [];
  const run = (method: string, id: string, write: boolean) =>
    capturePage({
      url: `${base}/page?method=${method}&id=${id}`,
      steps: [{ action: "click", selector: "button" }],
      ...(write ? { write } : {}),
    });

  before(async () => {
    process.env.API_ANYTHING_HOME = home;
    server = createServer((req, res) => {
      const url = new URL(req.url!, "http://x");
      if (url.pathname === "/item") sent.push(`${req.method} ${url.searchParams.get("id")}`);
      if (url.pathname !== "/page") return void res.end("{}");
      const [method, id] = [url.searchParams.get("method"), url.searchParams.get("id")];
      res.setHeader("content-type", "text/html");
      res.end(`<button onclick="fetch('/item?id=${id}',{method:'${method}'}).catch(()=>{})">go</button>`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // the first start asks Chrome for its user agent, which keeps the two runs of a round apart
    await run("POST", "first", true);
  });
  after(async () => {
    await closeBrowser();
    server.close();
    if (saved === undefined) delete process.env.API_ANYTHING_HOME;
    else process.env.API_ANYTHING_HOME = saved;
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  for (const [what, method, write] of [
    ["writes being learned", "POST", true],
    ["reads whose click deletes", "DELETE", false],
  ] as const)
    test(`two ${what} are both stopped`, async () => {
      sent = [];
      for (let i = 0; i < ROUNDS; i++) {
        await closeBrowser(); // only a context's first route is raced
        const ids = [`a${i}`, `b${i}`];
        const both = await Promise.all(ids.map((id) => run(method, id, write)));
        for (const [n, id] of ids.entries()) {
          const tried = both[n]!.exchanges.find((e) => e.request.url.endsWith(`/item?id=${id}`));
          assert.equal(tried?.aborted, true, `${id}: the click's request was seen and stopped`);
        }
      }
      assert.deepEqual(sent, [], "the server got what the guard stops");
    });
});
