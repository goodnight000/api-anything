/**
 * A Chromium with a DevTools port and a temporary profile of its own, started by a test to stand in for
 * the browser a user runs (API_ANYTHING_CDP), and what the user sees of it: its tabs and its cookies.
 */
import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createNet } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

/** A port nothing listened on a moment ago. Another test file may take it at any time: only for an address with no browser. */
export async function freePort(): Promise<number> {
  const s = createNet();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as { port: number };
  await new Promise((r) => s.close(r));
  return port;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A Chromium with a DevTools port, its own profile and one tab open at `url`: the user's browser. */
export interface UserBrowser {
  proc: ChildProcess;
  port: number;
  dir: string;
}
/** Chrome picks the port itself, unless `at` names the one a browser that ended had: one picked here could be taken meanwhile. */
export async function startUserBrowser(bin: string, url: string, at = 0): Promise<UserBrowser> {
  const dir = mkdtempSync(join(tmpdir(), "api-anything-attach-user-"));
  const proc = spawn(
    bin,
    [
      `--remote-debugging-port=${at}`,
      `--user-data-dir=${dir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--no-sandbox",
      // a user can allow a site's pop-ups: the guards on the tabs a run opens are proven with them allowed
      "--disable-popup-blocking",
      ...(process.env.DISPLAY ? [] : ["--headless=new"]),
      url,
    ],
    // a process group of its own, so stopping it stops its helper processes too
    { stdio: ["ignore", "ignore", "pipe"], detached: true },
  );
  let said = "";
  proc.stderr!.setEncoding("utf8").on("data", (s: string) => {
    said = (said + s).slice(-2000);
  });
  let port = at;
  for (const end = Date.now() + 20_000; Date.now() < end; ) {
    if (proc.exitCode !== null) throw new Error(`the browser exited with ${proc.exitCode}: ${said}`);
    try {
      port ||= Number(readFileSync(join(dir, "DevToolsActivePort"), "utf8").split("\n")[0]);
      if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok && (await userTabs(port)).length)
        return { proc, port, dir };
    } catch {
      /* not up yet */
    }
    await sleep(100);
  }
  kill(proc);
  throw new Error(`the browser did not open its DevTools port (${port || "none written"}): ${said}`);
}
/** The browser and every helper process it started (a killed browser's orphaned helpers keep writing to its profile). */
function kill(proc: ChildProcess): void {
  try {
    process.kill(-proc.pid!, "SIGKILL");
  } catch {
    proc.kill("SIGKILL");
  }
}

export async function stopUserBrowser(b: UserBrowser | undefined): Promise<void> {
  if (!b) return;
  if (b.proc.exitCode === null && b.proc.signalCode === null) {
    const exited = new Promise((r) => b.proc.once("exit", r));
    kill(b.proc);
    await exited;
  }
  // Its helpers may still be writing for a moment after they went (seen under a full suite's load:
  // ENOTEMPTY). A temporary profile left behind fails nothing.
  try {
    rmSync(b.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    /* left in the temp directory */
  }
}

/** The browser's open tabs, as its own DevTools endpoint lists them. */
export async function userTabs(port: number): Promise<{ id: string; url: string }[]> {
  const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as {
    id: string;
    url: string;
    type: string;
  }[];
  return list.filter((t) => t.type === "page").map(({ id, url }) => ({ id, url }));
}

/** The user's own cookies, read as the user would, from a connection of the test's. */
export async function userCookies(port: number): Promise<string[]> {
  const b = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  try {
    return (await b.contexts()[0]!.cookies()).map((c) => `${c.name}=${c.value}`);
  } finally {
    await b.close();
  }
}

/**
 * One of the user's own tabs, driven as the user drives it: a DevTools socket of that tab alone, with
 * no automation library between (Playwright answers a dialog nobody listens for, which the user would not).
 */
interface Reply {
  id?: number;
  result?: Record<string, unknown>;
  error?: { message: string };
}
export interface UserTab {
  send(method: string, params?: Record<string, unknown>): Promise<Reply>;
  /** the value of an expression in the tab's page */
  value(expression: string): Promise<unknown>;
  /** load `url`, and wait until the page's title is `title` */
  open(url: string, title?: string): Promise<void>;
  close(): void;
}
export async function userTab(port: number, id: string): Promise<UserTab> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/devtools/page/${id}`);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("the tab's DevTools socket did not open"));
  });
  let n = 0;
  const waiting = new Map<number, (m: Reply) => void>();
  ws.onmessage = (m) => {
    const d = JSON.parse(String(m.data)) as Reply;
    if (d.id) waiting.get(d.id)?.(d);
  };
  const send: UserTab["send"] = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++n;
      waiting.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const value = async (expression: string) =>
    ((await send("Runtime.evaluate", { expression })).result?.result as { value?: unknown } | undefined)?.value;
  return {
    send,
    value,
    async open(url, title) {
      await send("Page.navigate", { url });
      for (const end = Date.now() + 10_000; Date.now() < end; await sleep(50))
        if (
          title === undefined
            ? (await value("document.readyState")) === "complete"
            : (await value("document.title")) === title
        )
          return;
      throw new Error(`the user's tab did not show ${title ?? url}`);
    },
    close: () => ws.close(),
  };
}

/** The user signs in to `url` in their own browser: `cookie` ("name=value") in its default context. */
export async function userSignIn(port: number, url: string, cookie: string): Promise<void> {
  const b = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const [name, value] = cookie.split("=");
  await b.contexts()[0]!.addCookies([{ name: name!, value: value!, url }]);
  await b.close();
}
