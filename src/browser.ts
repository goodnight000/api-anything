/**
 * The browser layer: an installed Chromium (Google Chrome by default, or Brave, Edge, Chromium,
 * Vivaldi, Arc, or any `API_ANYTHING_BROWSER`) via playwright-core, one persistent profile per
 * process; or, with `API_ANYTHING_CDP`, a context of api-anything's own in a browser the user runs,
 * and with `API_ANYTHING_CDP_SESSIONS=user` tabs of its own in that browser's own context.
 * Produces raw Exchanges for the learner (tier 3 / create / heal) and tier-2 page fetches.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { isIP } from "node:net";
import { basename, join } from "node:path";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import type {
  Browser,
  BrowserContext,
  Cookie,
  chromium,
  Dialog,
  Frame,
  Page,
  Request,
  Response,
  Route,
  WebSocketRoute,
} from "playwright-core";
import {
  ATTACH_MS,
  ATTACH_PROMPT_MS,
  AttachError,
  attachEndpoint,
  attached,
  attachLock,
  attachSetting,
  browseMode,
  browseOnlyRefusal,
  CONNECT_MS,
  chromeRefused,
  discovered,
  lockRefused,
  ownProfileRefused,
  sessionsRefusal,
  unguardedRefused,
  userSessions,
} from "./attach.js";
import { fetchViaBrowse } from "./browse.js";
import { botWall } from "./classify.js";
import { escapeRe } from "./extract.js";
import { bodyOver, decodeBody, MAX_BODY_BYTES } from "./http.js";
import { claim, lockPath } from "./lock.js";
import { browserProxy, proxied } from "./proxy.js";
import { SIGN_IN_AUTOCOMPLETE, SIGN_IN_REFUSAL } from "./secrets.js";
import { missing, sameRequest, sentLog } from "./sent.js";
import { home, siteOf, writePrivate } from "./session.js";
import type { Request as Hop } from "./spec.js";
import { carriesField, isEventStream, STREAM_IDLE_MS, STREAM_MAX_MS, type StreamCut, streamCut } from "./stream.js";
import type { CaptureResult, Exchange, SeenDialog, StoredCookie, TriggerStep } from "./types.js";

let current: { key: string; profileDir: string; ctx: Promise<BrowserContext>; close: () => Promise<void> } | undefined;
let headlessUA: string | undefined;
/** each context's tier-2 pages, by origin: a page in one context is never handed to a call that runs in another */
const originPages = new WeakMap<BrowserContext, Map<string, OriginPage>>();
const originsIn = (ctx: BrowserContext): Map<string, OriginPage> => {
  let pages = originPages.get(ctx);
  if (!pages) {
    pages = new Map();
    originPages.set(ctx, pages);
  }
  return pages;
};
/** the contexts api-anything opened in an attached browser (API_ANYTHING_CDP) */
const guests = new WeakSet<BrowserContext>();
/**
 * The user's own context of an attached browser (API_ANYTHING_CDP_SESSIONS=user). It holds their tabs,
 * cookies, storage and service workers: nothing is installed on it, cleared from it or put into it,
 * and it is never closed.
 */
const theirs = new WeakSet<BrowserContext>();
/** api-anything's own context in a browser whose own context the user's specs run in, once a run needed one */
const guestOf = new WeakMap<Browser, Promise<BrowserContext>>();
/** api-anything's tabs in a user's context: the only pages there it listens to, answers, reads or closes */
const ownTabs = new WeakMap<BrowserContext, Set<Page>>();
const tabsIn = (ctx: BrowserContext): Set<Page> => {
  let tabs = ownTabs.get(ctx);
  if (!tabs) {
    tabs = new Set();
    ownTabs.set(ctx, tabs);
  }
  return tabs;
};
/** a context of a browser the user runs: api-anything's own in it, or the user's */
const inAttached = (ctx: BrowserContext) => guests.has(ctx) || theirs.has(ctx);
/** attached browsers api-anything is disconnecting from itself */
const leaving = new WeakSet<Browser>();
/** the pages a sign-in window shows, so a second window opens a page of its own */
const windowPages = new WeakSet<Page>();
/** each attached browser's hold on its lock (one process at a time) */
const locks = new WeakMap<Browser, () => void>();
/** how many times an attached browser went away on its own: a call that saw one says so */
let losses = 0;

// A browser locks a profile to one process. An unused one is closed after this much idle time, or sooner
// when another process is waiting for the profile, which it does for up to LOCK_WAIT_MS.
const IDLE_CLOSE_MS = 3_000;
const LOCK_WAIT_MS = 15_000;
// A server's calls are seconds apart, and a launch costs about a CPU-second, some 100 times what a call in
// an open browser does. An idle one costs about 5 ms a second, so past two minutes holding it costs more.
const WARM_MS = 120_000;
/** how often an idle browser's process looks for another one waiting */
const YIELD_MS = 500;
const LOCKED = /ProcessSingleton|profile (directory )?is already in use|SingletonLock/i;
// Windows Chrome closes its singleton process instead of naming the lock; Playwright sees a closed target.
const WINDOWS_LOCKED = /Target page, context or browser has been closed/i;

/** Whether a launch failure means another process owns the profile. */
export function isProfileLockError(message: string, platform = process.platform): boolean {
  return LOCKED.test(message) || (platform === "win32" && WINDOWS_LOCKED.test(message));
}

/** Another process holds api-anything's browser profile. */
export class ProfileInUse extends Error {
  constructor(
    dir: string,
    message = `the api-anything browser profile is in use by another process (an MCP server or another api-anything command): ${dir}`,
  ) {
    super(message);
    this.name = "ProfileInUse";
  }
}

/** A page that did not load (a timeout, a network error): nothing it would have sent was seen. */
export class PageUnreachable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PageUnreachable";
  }
}

let users = 0;
let idleTimer: NodeJS.Timeout | undefined;
let idleMs = IDLE_CLOSE_MS;
/** a run ended without its pages known to be closed: their guards last as long as the browser, so it is not kept */
let unclean = false;
/** a browser that can take no more guarded runs: it is closed as soon as the runs in it end */
let retired: typeof current;

/**
 * Keep an unused browser open for `ms` instead of 3 s. For a server only: an open browser keeps its
 * process alive, so a script that never calls `closeBrowser` would not end until then.
 */
export function keepBrowserWarm(ms = WARM_MS): void {
  idleMs = ms;
}

function scheduleIdleClose(): void {
  clearTimeout(idleTimer);
  const entry = current;
  if (!entry) return;
  const own = !entry.key.startsWith("attached ");
  const since = Date.now();
  const look = async () => {
    const idle = Date.now() - since;
    const spent = entry === retired || idle >= (own && !unclean ? idleMs : IDLE_CLOSE_MS);
    const close = spent || (own && (await profileWanted(entry.profileDir)));
    // a call may have come, or the browser gone, while the lock was asked about
    if (users > 0 || current !== entry) return;
    if (close) return void (await closeBrowser());
    // a site's page is not left running its scripts, signed in, for as long as the browser is kept
    if (idle >= IDLE_CLOSE_MS) await entry.ctx.then((c) => [...originsIn(c).values()].forEach(retire)).catch(() => {});
    if (users === 0 && current === entry) next(YIELD_MS);
  };
  const next = (ms: number) => {
    idleTimer = setTimeout(() => void look(), ms);
    idleTimer.unref();
  };
  // at once, too: calls that follow each other closer than YIELD_MS would never let a waiter be seen
  next(0);
}
/** Mark the browser busy; the returned function releases it (and starts the idle clock). */
function hold(): () => void {
  users++;
  clearTimeout(idleTimer);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--users === 0) scheduleIdleClose();
  };
}

/** Held by the process that waits for the profile, so its holder can tell, and lets go of it (lock.ts: the OS frees both). */
const wantLock = (profileDir: string) => `${profileDir}.want`;

/** Whether another process is waiting for the profile. */
async function profileWanted(profileDir: string): Promise<boolean> {
  try {
    const turn = await claim(wantLock(profileDir), 0);
    turn?.();
    return !turn;
  } catch {
    return false; // a home that cannot be written: the wait is Chrome's own lock alone
  }
}

/**
 * The profile's lock, taken in turn: waiting for it needs no Chrome started to find it held, and a
 * process that just gave the profile up queues behind the one it gave it up for.
 */
async function claimProfile(profileDir: string): Promise<() => void> {
  const until = Date.now() + LOCK_WAIT_MS;
  let held: (() => void) | undefined;
  try {
    const turn = await claim(wantLock(profileDir), LOCK_WAIT_MS);
    if (turn)
      try {
        held = await claim(profileDir, Math.max(0, until - Date.now()));
      } finally {
        turn();
      }
  } catch {
    return () => {}; // no lock can be kept in this home: Chrome's own is met at launch, as before
  }
  if (!held) throw new ProfileInUse(profileDir);
  return held;
}

async function launch(
  profileDir: string,
  options: Parameters<typeof chromium.launchPersistentContext>[1],
): Promise<BrowserContext> {
  const { chromium } = await import("playwright-core");
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      return await chromium.launchPersistentContext(profileDir, options);
    } catch (e) {
      if (!isProfileLockError((e as Error).message)) throw e;
      if (Date.now() > until) throw new ProfileInUse(profileDir);
      await sleep(500);
    }
  }
}

/**
 * The Chromium browsers api-anything can drive, in default order (Google Chrome first, then the
 * other Chromium builds people actually run). The list's paths are the standard install
 * locations, and `win` the one on Windows, under the per-user then per-machine roots; a portable
 * install — or any browser outside the list — is named by path through `API_ANYTHING_BROWSER`.
 */
const BROWSERS: { name: string; aliases: string[]; candidates: string[]; win?: string }[] = [
  {
    name: "Google Chrome",
    aliases: ["google chrome", "chrome"],
    candidates: [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/opt/google/chrome/chrome",
      "/usr/bin/google-chrome",
    ],
    win: "Google/Chrome/Application/chrome.exe",
  },
  {
    name: "Brave",
    aliases: ["brave", "brave browser", "bravebrowser"],
    candidates: [
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      "/opt/brave.com/brave/brave",
      "/usr/bin/brave-browser",
    ],
    win: "BraveSoftware/Brave-Browser/Application/brave.exe",
  },
  {
    name: "Microsoft Edge",
    aliases: ["microsoft edge", "edge", "msedge"],
    candidates: [
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/opt/microsoft/msedge/msedge",
      "/usr/bin/microsoft-edge",
    ],
    win: "Microsoft/Edge/Application/msedge.exe",
  },
  {
    name: "Chromium",
    aliases: ["chromium"],
    candidates: [
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
    ],
    win: "Chromium/Application/chrome.exe",
  },
  {
    name: "Vivaldi",
    aliases: ["vivaldi"],
    candidates: ["/Applications/Vivaldi.app/Contents/MacOS/Vivaldi", "/usr/bin/vivaldi"],
    win: "Vivaldi/Application/vivaldi.exe",
  },
  {
    name: "Arc",
    aliases: ["arc"],
    candidates: ["/Applications/Arc.app/Contents/MacOS/Arc"],
  },
];

/** One browser's installed executable (first that exists), or undefined. */
function browserBin(e: (typeof BROWSERS)[number]): string | undefined {
  const candidates =
    process.platform === "win32"
      ? [process.env.LOCALAPPDATA, process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"]].flatMap((root) =>
          root && e.win ? [join(root, e.win)] : [],
        )
      : e.candidates;
  return candidates.find((p) => existsSync(p));
}

/**
 * Resolve the browser to launch. `API_ANYTHING_BROWSER` is the escape hatch that also covers
 * browsers outside the list: a name ("brave", "Chrome", "microsoft edge") picks one of the
 * named ones, and a path (e.g. a portable build) picks whatever it points at. Without the
 * variable, the first installed browser in the list's order. Returns undefined when nothing is
 * found, so callers skip cleanly (the plain-HTTP tier needs no browser).
 */
export function browserChoice(): { name: string; bin: string } | undefined {
  const env = process.env.API_ANYTHING_BROWSER?.trim();
  if (env) {
    if (env.includes("/") || env.includes("\\")) {
      return existsSync(env) ? { name: basename(env).replace(/\.(exe|app)$/i, ""), bin: env } : undefined;
    }
    const wanted = env
      .toLowerCase()
      .replace(/\.(exe|app)$/i, "")
      .replace(/[-_]/g, " ")
      .replace(/\s+/g, " ");
    const hit = BROWSERS.find((b) => b.aliases.includes(wanted));
    if (!hit) return undefined; // an unknown name: a path would work
    const bin = browserBin(hit);
    return bin ? { name: hit.name, bin } : undefined;
  }
  for (const b of BROWSERS) {
    const bin = browserBin(b);
    if (bin) return { name: b.name, bin };
  }
  return undefined;
}

/**
 * Checked up front so callers can skip cleanly. An attached browser counts, and so does a setting the
 * browser tiers refuse: attaching says what is wrong with it.
 */
export const browserAvailable = (): boolean => attached() || !!sessionsRefusal() || browseMode() || !!browserChoice();

// Default headless UA says "HeadlessChrome/<v>" and x.com answers 403. sec-ch-ua already
// carries the browser's name, so only the UA string needs the fix.
async function probeHeadlessUA(): Promise<string> {
  const { chromium } = await import("playwright-core");
  const b = await chromium.launch({ executablePath: browserChoice()?.bin, headless: true });
  try {
    const p = await b.newPage();
    return (await p.evaluate(() => navigator.userAgent)).replace("HeadlessChrome", "Chrome");
  } finally {
    await b.close();
  }
}

/**
 * The user agent a headless browser is given. Asking it means starting it once more (most of a
 * cold call's time), so the answer is kept under the home, by the binary's path, modification
 * time and size: an update changes those, and then, or when the file cannot be read, it is
 * asked again.
 */
export async function headlessUserAgent(): Promise<string> {
  // the name from before other browsers: renaming it would orphan every install's cache
  const file = join(home(), "chrome-ua.json");
  let key: string | undefined;
  try {
    const choice = browserChoice();
    if (choice) {
      const s = statSync(choice.bin);
      key = `${choice.bin}:${s.mtimeMs}:${s.size}`;
    }
    const kept = JSON.parse(readFileSync(file, "utf8")) as { key?: unknown; ua?: unknown };
    if (kept.key === key && typeof kept.ua === "string" && /Chrome\/\d/.test(kept.ua) && !/Headless/.test(kept.ua))
      return kept.ua;
  } catch {
    /* nothing kept, or nothing usable */
  }
  const ua = await probeHeadlessUA();
  try {
    if (key) writePrivate(file, JSON.stringify({ key, ua }));
  } catch {
    /* a home that cannot be written: asked again next time */
  }
  return ua;
}

/**
 * The process-wide persistent context. A different profileDir or headless mode closes the old one
 * first, since Chrome locks a profile to one running instance. With API_ANYTHING_CDP it is a context
 * of api-anything's own in the attached browser instead, whatever the profileDir and mode. `own`:
 * the run is of the user's own spec or a page they named, so with API_ANYTHING_CDP_SESSIONS=user it
 * is in the browser's own context, with the sign-ins it holds; any other run there keeps to
 * api-anything's own context.
 */
export function openBrowser({
  profileDir,
  headless = true,
  own = false,
}: {
  profileDir: string;
  headless?: boolean;
  own?: boolean;
}): Promise<BrowserContext> {
  const refused = sessionsRefusal();
  if (refused) return Promise.reject(refused);
  const cdp = attachSetting();
  if (browseMode() && !cdp)
    return Promise.reject(browseOnlyRefusal("opening a browser context for a capture, trigger or login"));
  const key = cdp
    ? `attached ${cdp}${userSessions() ? " user" : ""}`
    : `${headless ? "headless" : "headed"} ${profileDir}`;
  if (current && current.key === key) {
    if (users === 0) scheduleIdleClose();
    return forRun(current.ctx, own);
  }
  clearTimeout(idleTimer);
  const prev = current;
  if (cdp) {
    const ctx = (async () => {
      if (prev) await prev.close();
      const c = await attach();
      const gone = () => {
        if (current?.ctx === ctx) current = undefined;
      };
      c.on("close", gone);
      c.browser()?.on("disconnected", gone);
      return c;
    })();
    return forRun(track({ key, profileDir, ctx, close: () => leave(ctx) }), own);
  }
  const ctx = (async () => {
    if (prev) await prev.close();
    if (headless) headlessUA ??= await headlessUserAgent();
    const proxy = browserProxy();
    const letGo = await claimProfile(profileDir);
    const c = await launch(profileDir, {
      executablePath: browserChoice()?.bin,
      headless,
      userAgent: headless ? headlessUA : undefined,
      viewport: headless ? undefined : null,
      // A service worker's fetches bypass routing (so write interception) and hide requests from capture.
      serviceWorkers: "block",
      // Playwright's own SIGTERM handler keeps the process alive; Chrome exits with its pipe anyway.
      handleSIGTERM: false,
      // API_ANYTHING_PROXY: tiers 2 and 3, learning and `login --window` leave from the address tier 1 uses
      proxy,
    }).catch((e) => {
      letGo();
      throw e;
    });
    c.on("close", () => {
      letGo();
      if (current?.ctx === ctx) current = undefined;
    });
    if (proxy) await guardCleartext(c);
    return c;
  })();
  return track({ key, profileDir, ctx, close: () => closeContext(ctx) });
}

/** Make `entry` the process's browser, idle-closed once it is up and unused, forgotten if it fails. */
function track(entry: NonNullable<typeof current>): Promise<BrowserContext> {
  const { ctx } = entry;
  current = entry;
  unclean = false;
  void ctx.then(
    () => {
      if (users === 0 && current?.ctx === ctx) scheduleIdleClose();
    },
    () => {
      if (current?.ctx === ctx) current = undefined;
    },
  );
  return ctx;
}

const firstLine = (e: unknown) => (e as Error).message.split("\n")[0]!;

/**
 * The context a run is in. Attached with API_ANYTHING_CDP_SESSIONS=user, the process's context is the
 * user's own: a run that is not of their own spec (someone else's spec, a bare call, `learn_site`, the
 * sign-in window) gets api-anything's own context in that browser instead, as when attached without it.
 */
const forRun = (ctx: Promise<BrowserContext>, own: boolean): Promise<BrowserContext> =>
  own || !userSessions() ? ctx : ctx.then((c) => (theirs.has(c) ? guestIn(c.browser()!) : c));

/**
 * A context of api-anything's own in an attached browser, opened once. The user's tabs, cookies,
 * storage and service workers are in the browser's default context, never in this one, and what
 * api-anything installs on a context (routes, the socket guard, the service-worker block) reaches
 * its own pages only. `only`: it is all this connection is for, so a browser that opens none is left.
 */
function guestIn(browser: Browser, only = false): Promise<BrowserContext> {
  let guest = guestOf.get(browser);
  if (!guest) {
    // A service worker's fetches bypass routing (so write interception): in a fresh context none is registered, and none can be.
    guest = browser.newContext({ serviceWorkers: "block", viewport: null }).then(
      (c) => {
        guests.add(c);
        return c;
      },
      async (e) => {
        guestOf.delete(browser);
        if (only) {
          leaving.add(browser);
          await within(browser.close(), undefined);
        }
        throw new AttachError(
          `the browser at API_ANYTHING_CDP would not open a context for api-anything: ${firstLine(e)}`,
          "attach to a Chromium browser, or unset API_ANYTHING_CDP",
        );
      },
    );
    guestOf.set(browser, guest);
  }
  return guest;
}

/**
 * Attach to the browser API_ANYTHING_CDP names: a context of api-anything's own in it, or, with
 * API_ANYTHING_CDP_SESSIONS=user, the browser's own context, where the user's own specs run in tabs
 * api-anything opens. Throws AttachError when nothing of the call can have been sent.
 */
async function attach(): Promise<BrowserContext> {
  const found = discovered();
  const endpoint = await attachEndpoint();
  const { host } = new URL(endpoint);
  // One process at a time, as with the profile: another DevTools client takes this one's tabs for the
  // browser's own and answers their dialogs (seen: a confirm a write's learning accepts, dismissed).
  const file = attachLock(host);
  const release = await claim(file, LOCK_WAIT_MS).catch((e) => {
    throw lockRefused(host, lockPath(file), e);
  });
  if (!release)
    throw new ProfileInUse(
      host,
      `the browser at ${host} (API_ANYTHING_CDP) is in use by another api-anything process (an MCP server or another api-anything command)`,
    );
  const { chromium } = await import("playwright-core");
  let browser: Browser;
  try {
    // noDefaults: Playwright leaves the user's own context as it is (no emulated media, no downloads policy).
    // The endpoint Chrome opened itself waits for the user to allow the connection.
    browser = await chromium.connectOverCDP(endpoint, {
      timeout: found ? ATTACH_PROMPT_MS : CONNECT_MS,
      noDefaults: true,
    });
  } catch (e) {
    release();
    if (found) throw chromeRefused(host, e);
    throw new AttachError(
      `could not attach to the browser at API_ANYTHING_CDP: ${firstLine(e)}`,
      "check that the browser is running with --remote-debugging-port, or unset API_ANYTHING_CDP",
    );
  }
  locks.set(browser, release);
  browser.on("disconnected", () => {
    release();
    if (!leaving.has(browser)) losses++;
  });
  if (!userSessions()) return guestIn(browser, true);
  const c = browser.contexts()[0];
  if (!c) {
    leaving.add(browser);
    await within(browser.close(), undefined);
    throw new AttachError(
      "the browser at API_ANYTHING_CDP shows no context of its own to run in (API_ANYTHING_CDP_SESSIONS=user)",
      "attach to a Chromium browser, or unset API_ANYTHING_CDP_SESSIONS",
    );
  }
  theirs.add(c);
  // Playwright dismisses a dialog nothing listens for (seen: a confirm in the user's own tab, answered
  // "cancel" while api-anything was attached). With a listener on the context it is left open, theirs
  // to answer; api-anything's own tabs each have a listener that answers.
  c.on("dialog", () => {});
  return c;
}

/**
 * Close what api-anything opened (its own context; in the user's context its own tabs, one by one),
 * then disconnect: the browser, the user's context and their tabs stay as they are.
 */
async function leave(ctx: Promise<BrowserContext>): Promise<void> {
  const c = await ctx.catch(() => undefined);
  const browser = c?.browser();
  if (!c || !browser) return;
  leaving.add(browser);
  if (theirs.has(c)) {
    await Promise.all([...tabsIn(c)].map((p) => within(p.close(), undefined)));
    const guest = await guestOf.get(browser)?.catch(() => undefined);
    if (guest) await within(guest.close(), undefined);
  } else await within(c.close(), undefined);
  await within(browser.close(), undefined);
  // the disconnect lets go of it too, unless the browser did not answer
  locks.get(browser)?.();
}

/**
 * What a tab of api-anything's in the user's context is given, on a DevTools session kept for as long
 * as the tab: its requests go past the profile's service workers, which would answer them before any
 * route, tap or capture sees them (in api-anything's own contexts none can be registered); and it acts
 * as the visible tab, since a tab in the background runs no animation frame, so a click on it never
 * settles (seen: every click step timed out).
 */
async function ownSession(ctx: BrowserContext, page: Page): Promise<void> {
  const cdp = await ctx.newCDPSession(page);
  // the bypass is honoured only on a session that has the Network domain on (seen: alone, the worker still answered)
  await cdp.send("Network.enable");
  await cdp.send("Network.setBypassServiceWorker", { bypass: true });
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
}

/**
 * A new tab for a run. In the user's context it is opened in the background, so the tab they are on
 * keeps the window, and found again by a mark in its address: a page is told from the user's by that
 * alone, never by asking a tab that may be theirs. A browser that opens none in the background gets
 * one in front.
 */
async function openTab(ctx: BrowserContext): Promise<Page> {
  if (!theirs.has(ctx)) return ctx.newPage();
  const mark = `about:blank#api-anything-${randomUUID()}`;
  const found = ctx
    .waitForEvent("page", { predicate: (p) => p.url() === mark, timeout: ATTACH_MS })
    .catch(() => undefined);
  let page: Page | undefined;
  const cdp = await ctx.browser()!.newBrowserCDPSession();
  try {
    const { targetId } = await cdp.send("Target.createTarget", { url: mark, background: true });
    page = await found;
    if (!page) await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
  } catch {
    /* no tab in the background here */
  } finally {
    void cdp.detach().catch(() => {});
  }
  page ??= await ctx.newPage();
  const tabs = tabsIn(ctx);
  tabs.add(page);
  page.once("close", () => tabs.delete(page));
  try {
    await ownSession(ctx, page);
  } catch (e) {
    await within(page.close(), undefined);
    throw new Error(`could not keep the profile's service workers from api-anything's tab: ${firstLine(e)}`);
  }
  return page;
}

/**
 * The cookies the user's browser would send to `urls`, asked of the browser for those addresses
 * alone through one of api-anything's own tabs: no other site's cookie leaves the browser.
 */
async function cookiesFor(ctx: BrowserContext, page: Page, urls: string[]): Promise<StoredCookie[]> {
  const cdp = await ctx.newCDPSession(page);
  try {
    const { cookies } = await cdp.send("Network.getCookies", { urls });
    return cookies.map((c) => toStored({ ...c, expires: c.session ? -1 : c.expires }));
  } finally {
    void cdp.detach().catch(() => {});
  }
}

/** Of `urls`, the http(s) addresses on the site of `url`, each once without its query: what a site's cookies are asked for. */
function siteUrls(url: string, urls: string[]): string[] {
  const site = siteOf(new URL(url).hostname);
  const out = new Set<string>();
  for (const u of [url, ...urls]) {
    const at = URL.parse(u);
    if (at && /^https?:$/.test(at.protocol) && siteOf(at.hostname) === site) out.add(at.origin + at.pathname);
  }
  return [...out];
}

/** A run in api-anything's context of an attached browser, by the cookies of one site it was seeded with. */
interface Carry {
  site: string;
  /** the cookies put in, or "none" for a run that carries no stored cookies */
  key: string;
  runs: number;
  /** the site cleared and the cookies put in */
  ready: Promise<void>;
  freed: Promise<void>;
  free: () => void;
}
/** per attached context, per site: the runs in flight and what they were seeded with */
const carrying = new WeakMap<BrowserContext, Map<string, Carry>>();

/** A registrable domain and every host under it, as a cookie's domain names one. */
const under = (site: string) => new RegExp(`(^|\\.)${escapeRe(site)}$`);

/**
 * Put into api-anything's context of an attached browser what a run may carry, and nothing else of
 * its site: the site's cookies are cleared, then `jar`'s are added (undefined: a run that may carry
 * none). The site is the registrable domain of `url` and of each cookie put in, the scope a run's
 * cookies are read back in. The context is shared by the process's runs, so one seeded otherwise
 * waits (up to `waitMs`, then ProfileInUse) for those in flight on the same site to end: clearing
 * for it would take their cookies. One seeded alike joins them, as in api-anything's own profile.
 * Returns what the run calls when it ends. In api-anything's own profile nothing happens: it holds
 * the jar already.
 */
async function seed(ctx: BrowserContext, url: string, jar: StoredCookie[] | undefined, waitMs: number) {
  if (!guests.has(ctx)) return () => {};
  const now = Date.now() / 1000;
  const live = (jar ?? []).filter((c) => !(c.expires > 0 && c.expires <= now));
  // everything the browser stores of a cookie: two runs share a context only when all of it is equal
  const key = jar
    ? JSON.stringify(
        live
          .map((c) => [
            c.name,
            c.domain.toLowerCase(),
            c.path || "/",
            c.value,
            c.expires,
            c.httpOnly,
            c.secure,
            c.sameSite ?? "",
          ])
          .map((x) => JSON.stringify(x))
          .sort(),
      )
    : "none";
  const host = (d: string) => d.replace(/^\./, "").toLowerCase();
  const sites = [...new Set([new URL(url).hostname, ...live.map((c) => c.domain)].map((h) => siteOf(host(h))))];
  const held = carrying.get(ctx) ?? new Map<string, Carry>();
  carrying.set(ctx, held);
  const until = Date.now() + waitMs;
  for (;;) {
    const other = sites.map((s) => held.get(s)).find((c) => c && c.key !== key);
    if (!other) break;
    const left = until - Date.now();
    const ended = other.freed.then(() => true);
    const freed = left > 0 && (await within(ended, false, left));
    if (!freed)
      throw new ProfileInUse(
        other.site,
        `api-anything's context in the attached browser (API_ANYTHING_CDP) stayed in use by another call to ${other.site} that carries other cookies`,
      );
  }
  const fresh = sites.filter((s) => !held.has(s));
  const ready = (async () => {
    for (const s of fresh) await ctx.clearCookies({ domain: under(s) });
    // one at a time: the browser refuses a whole batch for one cookie it will not take
    for (const c of live)
      if (fresh.includes(siteOf(host(c.domain)))) await ctx.addCookies([toPlaywright(c)]).catch(() => {});
  })();
  for (const site of fresh) {
    let free = () => {};
    const freed = new Promise<void>((r) => (free = r));
    held.set(site, { site, key, runs: 0, ready, freed, free });
  }
  const mine = sites.map((s) => held.get(s)!);
  for (const c of mine) c.runs++;
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    for (const c of mine)
      if (--c.runs === 0) {
        if (held.get(c.site) === c) held.delete(c.site);
        c.free();
      }
  };
  try {
    await Promise.all(mine.map((c) => c.ready));
  } catch (e) {
    end();
    throw e;
  }
  return end;
}

/**
 * Attached: take `site`'s cookies out of api-anything's context in the browser, if one is open
 * (`logout`). A run being seeded is let finish first, so nothing it puts in comes after. The user's
 * own context is not touched, whether or not their own specs run in it.
 */
export async function forgetAttachedSite(site: string): Promise<void> {
  const open = current?.key.startsWith("attached ") ? await current.ctx.catch(() => undefined) : undefined;
  const browser = open?.browser();
  const ctx = open && theirs.has(open) ? await (browser && guestOf.get(browser))?.catch(() => undefined) : open;
  if (!ctx || !guests.has(ctx)) return;
  const s = siteOf(site.toLowerCase());
  await Promise.allSettled([...(carrying.get(ctx)?.values() ?? [])].filter((c) => c.site === s).map((c) => c.ready));
  await ctx.clearCookies({ domain: under(s) });
}

/** `run`, whose failure says so first when an attached browser went away meanwhile, in an error of the same kind. */
async function notingLoss<T>(run: () => Promise<T>): Promise<T> {
  const before = losses;
  try {
    return await run();
  } catch (e) {
    if (losses === before || e instanceof AttachError) throw e;
    const message = `the attached browser (API_ANYTHING_CDP) went away during the call: ${firstLine(e)}`;
    throw e instanceof PageUnreachable ? new PageUnreachable(message) : new Error(message);
  }
}

/**
 * With a proxy, a plain-http request through it that would carry the profile's cookies is stopped:
 * the proxy would read them. Registered first, so it runs after every run's own guard has passed the
 * request on. A redirect's later hops are not routed (Playwright routes a request's first URL only).
 */
async function guardCleartext(c: BrowserContext): Promise<void> {
  await c.route(
    (u) => u.protocol === "http:" && proxied(u.href),
    async (route) => {
      if ((await c.cookies(route.request().url())).length) return route.abort("accessdenied");
      return route.fallback();
    },
  );
}

async function closeContext(ctx: Promise<BrowserContext>): Promise<void> {
  try {
    await (await ctx).close();
  } catch {
    // launch failed or already closed
  }
}

/**
 * Close the shared context. Call it before a normal exit: an open context keeps the event loop
 * alive. On signals and hard exits Playwright kills the Chrome it launched by itself.
 */
export async function closeBrowser(): Promise<void> {
  const c = current;
  current = undefined;
  if (c) await c.close();
}

/**
 * Close the browser now if no call is using it, and wait for it to exit. A host plans from the profile on
 * disk, which a running browser locks (so plans fail closed to signed in) and has not flushed.
 */
export async function closeIdleBrowser(): Promise<void> {
  if (users === 0 && current) {
    clearTimeout(idleTimer);
    await closeBrowser();
  }
}

/** A browser's cookie with the fields a jar keeps, and no other. */
const toStored = (c: StoredCookie): StoredCookie => ({
  name: c.name,
  value: c.value,
  domain: c.domain,
  path: c.path,
  expires: c.expires,
  httpOnly: c.httpOnly,
  secure: c.secure,
  sameSite: c.sameSite,
});

/** Of `cookies`, those of url's site: its registrable domain and every host under it. */
function ofSite<C extends { domain: string }>(cookies: C[], url: string): C[] {
  const inSite = under(siteOf(new URL(url).hostname));
  return cookies.filter((c) => inSite.test(c.domain));
}

const siteCookies = (cookies: Cookie[], url: string): StoredCookie[] => ofSite(cookies, url).map(toStored);

/**
 * The profile's current cookies for url's site: the cheap auth refresh, no page load. `own`: for the
 * user's own spec, so with API_ANYTHING_CDP_SESSIONS=user they are the attached browser's own, asked
 * for `url` and the site's other addresses (`pages`) only; any other read of an attached browser's
 * cookies is refused.
 */
export async function profileCookies({
  url,
  profileDir,
  own = false,
  pages = [],
}: {
  url: string;
  profileDir: string;
  own?: boolean;
  pages?: string[];
}): Promise<StoredCookie[]> {
  if (attached() && !(own && userSessions())) throw ownProfileRefused("reading the profile's cookies");
  const release = hold();
  try {
    const ctx = await openBrowser({ profileDir, own });
    if (!theirs.has(ctx)) return siteCookies(await ctx.cookies(), url);
    const page = await openTab(ctx);
    try {
      return ofSite(await cookiesFor(ctx, page, siteUrls(url, pages)), url);
    } finally {
      await within(page.close(), undefined);
    }
  } finally {
    release();
  }
}

// Playwright wants a domain that starts with a dot or an exact host; a leading-dot domain plus path is safe.
const toPlaywright = (c: StoredCookie) => ({
  ...toStored(c),
  path: c.path || "/",
  expires: c.expires > 0 ? c.expires : undefined,
});

/** Put imported cookies into api-anything's own Chrome profile, so tier 2/3 and heals are logged in too. */
export async function addCookiesToProfile(cookies: StoredCookie[], profileDir: string): Promise<void> {
  if (attached()) throw ownProfileRefused("putting cookies into the profile");
  if (!cookies.length) return;
  const release = hold();
  try {
    const ctx = await openBrowser({ profileDir });
    await ctx.addCookies(cookies.map(toPlaywright));
  } finally {
    release();
  }
}

/**
 * Clear one site from the profile: the cookies of any host under the registrable domain `site`, then
 * what its pages stored (localStorage, IndexedDB, caches, service workers) for the https and http
 * origins of the domain, its www. host, every host those cookies were on, and `origins` under it (a
 * port is part of an origin, and no cookie names one). Throws when the cookies could not be cleared;
 * answers whether the storage was.
 */
export async function clearProfileSite(site: string, profileDir: string, origins: string[] = []): Promise<boolean> {
  // the attached browser's cookies and storage are the user's, and never cleared
  if (attached()) throw ownProfileRefused("clearing the site from the profile");
  const release = hold();
  try {
    const ctx = await openBrowser({ profileDir });
    const inSite = under(site);
    const hosts = new Set(
      isIP(site.replace(/^\[|\]$/g, "")) || site.startsWith("www.") ? [site] : [site, `www.${site}`],
    );
    for (const c of await ctx.cookies()) {
      const host = c.domain.replace(/^\./, "").toLowerCase();
      if (inSite.test(host)) hosts.add(host);
    }
    await ctx.clearCookies({ domain: inSite });
    // a page loaded while signed in may still show and use what it was given
    for (const p of originsIn(ctx).values()) if (inSite.test(new URL(p.origin).hostname)) retire(p);
    const all = new Set([...hosts].flatMap((h) => [`https://${h}`, `http://${h}`]));
    for (const o of origins) {
      const u = URL.parse(o);
      if (u && /^https?:$/.test(u.protocol) && inSite.test(u.hostname)) all.add(u.origin);
    }
    let page: Page | undefined;
    try {
      page = await ctx.newPage();
      const cdp = await ctx.newCDPSession(page);
      for (const origin of all) await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
      return true;
    } catch {
      return false;
    } finally {
      await page?.close().catch(() => {});
    }
  } finally {
    release();
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
// Binary resources: their bodies are never useful to the learner and are not valid UTF-8. A WebSocket's
// messages are not a body. An event stream's is read as it arrives (streamTap), to a bound.
const NO_BODY = new Set(["image", "media", "font", "stylesheet", "websocket"]);
const QUIET_MS = 500;
// Streams never finish; a request open this long is a long poll or a hung tracker, not the data.
const LONG_LIVED = new Set(["eventsource", "websocket"]);
const LONG_MS = 3000;
// An endpoint hit more often than this is polling or a beacon: its repeats are not "still loading".
const REPEATS = 2;
// Pages that fetch their data a moment after load (deferred hydration): how long to wait for a first XHR.
const FIRST_XHR_MS = 2000;
// With an op's match: how long a quiet page may go without firing it before the run gives up on it.
const MATCH_GRACE_MS = 3000;
// How long a bot challenge's interstitial may take to solve itself and load the real page.
const CHALLENGE_WAIT_MS = 15_000;

type SocketGuard = (e: Exchange) => boolean;
const socketGuards = new WeakMap<BrowserContext, { guards: Set<SocketGuard>; ready: Promise<void> }>();

// How long to wait before each new ask: a page of another run takes a moment to close.
const ASK_AGAIN_MS = [0, 50, 100, 200];

/**
 * Asks a context that other runs use too for a route. Playwright turns one on page by page, and a page of
 * another run that closes meanwhile fails the ask, though the browser is as it was: it is asked again.
 */
async function askAgain(add: () => Promise<unknown>, undo?: () => Promise<void>): Promise<void> {
  for (const wait of [...ASK_AGAIN_MS, undefined])
    try {
      await add();
      return;
    } catch (e) {
      // Playwright keeps a route it could not turn on
      await undo?.().catch(() => {});
      if (wait === undefined) throw e;
      await sleep(wait);
    }
}

type Handler = (route: Route) => unknown;
/** how often a route was asked for in a context that runs share: each time can lose another run a request (sent.ts) */
const routings = new WeakMap<BrowserContext, number>();
export const routeAll = (ctx: BrowserContext, handler: Handler) => {
  const count = () => void routings.set(ctx, (routings.get(ctx) ?? 0) + 1);
  return askAgain(
    // before and after: a run that starts in between has it going in beside it too
    () => {
      count();
      return ctx.route("**/*", handler).finally(count);
    },
    () => ctx.unroute("**/*", handler),
  );
};

/**
 * The guards of the messages pages send over WebSockets, once the route that asks them is in: one for the
 * whole context, as a popup's socket opens before a per-page route could be set. When it cannot go in, it
 * never will: Playwright keeps the first failure for the life of the context (`trigger` takes a new browser).
 */
async function socketRoute(ctx: BrowserContext): Promise<Set<SocketGuard>> {
  let g = socketGuards.get(ctx);
  if (!g) {
    const guards = new Set<SocketGuard>();
    const onSocket = (ws: WebSocketRoute) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => {
        const ex: Exchange = {
          id: 0,
          resourceType: "websocket",
          request: { method: "SEND", url: ws.url(), headers: {} },
        };
        if (![...guards].some((drop) => drop(ex))) server.send(m);
      });
    };
    // of two routes that match, Playwright calls one: asking again adds no second handler to a socket
    g = { guards, ready: askAgain(() => ctx.routeWebSocket(/.*/, onSocket)) };
    socketGuards.set(ctx, g);
  }
  await g.ready;
  return g.guards;
}

/**
 * Drop WebSocket messages a page sends while `guard` says so, in every page of the context; returns the
 * function that removes this guard.
 * ponytail: a socket can't be traced to its page, so a concurrent run's sends are guarded too
 * while a write is being learned; that errs on the side of not sending.
 */
async function guardSockets(ctx: BrowserContext, guard: SocketGuard): Promise<() => void> {
  const guards = await socketRoute(ctx);
  guards.add(guard);
  return () => guards.delete(guard);
}

// How long a page gets to be emptied, and then to close, before the run ends without waiting for it.
const SEAL_MS = 5000;
// How long an emptied page is still watched before it is closed. What the old document sent as it went comes to
// the guard by another way than the browser's answers to it, so an answer does not show that all has come: seen up
// to 45 ms late on a busy machine, about once in 300 pages, and a page closed before its guard has answered lets
// the request go.
const LATE_MS = 300;
/** A call into a page, given up on after a while: a hung renderer answers nothing, and evaluate() and close() have no timeout. */
const within = <T>(p: Promise<T>, otherwise: T, ms = SEAL_MS): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<T>((r) => {
    timer = setTimeout(() => r(otherwise), ms);
  });
  // cleared when the call settles first: a timer left running keeps the process alive for its 5 s
  return Promise.race([p.catch(() => otherwise), late]).finally(() => clearTimeout(timer));
};

/**
 * Whether `p` settled within `ms`; what it throws by then, it throws. One given up on is left to end
 * unheard: closing its page rejects it, and nothing else would handle that.
 */
const inTime = (p: Promise<unknown>, ms: number): Promise<boolean> => {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((r) => {
    timer = setTimeout(() => {
      p.catch(() => {});
      r(false);
    }, ms);
  });
  return Promise.race([p.then(() => true), late]).finally(() => clearTimeout(timer));
};

/**
 * Who opened each tab of a browser, kept on a DevTools session of the browser itself. That session
 * outlives every page, so a tab can be asked about, and closed, after the tab that opened it is
 * gone; and the record is kept as tabs appear, since the browser forgets who opened a tab once the
 * opener is closed (as does Playwright's opener()). It holds open tabs only: when one closes, the
 * tabs it opened pass to the tab that opened it, so ancestry survives without the dead.
 */
interface Tabs {
  /** each open tab that another tab opened, with that tab (or, once it closed, the one that opened it) */
  openerOf: Map<string, string>;
  /** called whenever a tab closes */
  watchers: Set<() => void>;
  /** resolves with every tab the browser has now in the record */
  sync(): Promise<void>;
  /** close a tab, whether or not Playwright has a page for it */
  close(targetId: string): Promise<unknown>;
}
const tabRecords = new WeakMap<BrowserContext, Promise<Tabs>>();
export function tabsOf(ctx: BrowserContext): Promise<Tabs> {
  let record = tabRecords.get(ctx);
  if (!record) {
    record = (async () => {
      const browser = ctx.browser();
      if (!browser) throw new Error("this browser gives no session to watch its tabs through");
      const cdp = await browser.newBrowserCDPSession();
      const tabs: Tabs = {
        openerOf: new Map(),
        watchers: new Set(),
        sync: async () => (await cdp.send("Target.getTargets")).targetInfos.forEach(note),
        close: (targetId) => cdp.send("Target.closeTarget", { targetId }),
      };
      const note = (t: { targetId: string; openerId?: string }) =>
        void (t.openerId && tabs.openerOf.set(t.targetId, t.openerId));
      cdp.on("Target.targetCreated", (e) => note(e.targetInfo));
      cdp.on("Target.targetDestroyed", ({ targetId }) => {
        const opener = tabs.openerOf.get(targetId);
        tabs.openerOf.delete(targetId);
        if (opener) for (const [id, by] of tabs.openerOf) if (by === targetId) tabs.openerOf.set(id, opener);
        for (const changed of [...tabs.watchers]) changed();
      });
      await cdp.send("Target.setDiscoverTargets", { discover: true });
      return tabs;
    })();
    tabRecords.set(ctx, record);
    record.catch(() => tabRecords.delete(ctx));
  }
  return record;
}

/**
 * One page's requests as Chrome pauses them, below Playwright's routes, on a DevTools session of
 * our own. A route is not asked about every request. Playwright continues by itself, calling no
 * handler: every hop of a redirect (so an asset the guard allowed can be sent on to a write), and
 * any paused request that has no network id, which is what a document sends as it unloads (a
 * pagehide beacon, a keepalive fetch, an image ping) and a deferred fetchLater(). `drop` is asked
 * about each request, and told whether a route will see it too; a hop keeps the resource type of
 * the request that was redirected, and `drop` is given the request that started its chain (`via`).
 * ponytail: a frame on another site is a target of its own. Its redirect hops would need a tap on
 * the frame; what it sends as it unloads is seen by no session, its own included (tried: the
 * target is gone before the document unloads), only by interception on the browser target, for
 * every run at once.
 */
interface Tap {
  /** the page's DevTools target */
  id: string;
  /** resolves once every request paused so far has its answer */
  answered(): Promise<void>;
}
async function tap(
  ctx: BrowserContext,
  page: Page,
  drop: (e: Exchange, routed: boolean, via?: Exchange) => boolean,
): Promise<Tap> {
  const cdp = await ctx.newCDPSession(page);
  const answers = new Set<Promise<unknown>>();
  /** the request each chain of redirects started from, by network id */
  const chains = new Map<string, Exchange>();
  cdp.on("Fetch.requestPaused", (e) => {
    const ex: Exchange = {
      id: 0,
      resourceType: e.resourceType.toLowerCase(),
      request: {
        method: e.request.method,
        url: e.request.url + (e.request.urlFragment ?? ""),
        headers: Object.fromEntries(Object.entries(e.request.headers).map(([k, v]) => [k.toLowerCase(), v])),
        body: e.request.postData,
      },
    };
    const { requestId } = e;
    // A hop goes on under its request's network id. Chrome marks it with redirectedRequestId, but
    // not a cross-origin fetch's: the id seen before is what tells it.
    const via = e.networkId ? chains.get(e.networkId) : undefined;
    if (e.networkId && !via) chains.set(e.networkId, ex);
    const answer = (
      drop(ex, !!e.networkId && !via && !e.redirectedRequestId, via)
        ? cdp.send("Fetch.failRequest", { requestId, errorReason: "Aborted" })
        : cdp.send("Fetch.continueRequest", { requestId })
    ).catch(() => {}); // the request or its page is gone
    answers.add(answer);
    void answer.then(() => answers.delete(answer));
  });
  const enable = () => cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  await enable();
  return {
    id: (await cdp.send("Target.getTargetInfo")).targetInfo.targetId,
    async answered() {
      // a round trip through the browser: every request it paused before this has been reported
      await enable().catch(() => {});
      await Promise.all(answers);
    },
  };
}

/** One event stream a page is receiving, as its DevTools session reports it. */
export interface Streaming {
  url: string;
  method: string;
  chunks: Buffer[];
  bytes: number;
  /** when its response came, and when the last piece carrying a field did (stream.ts carriesField) */
  start: number;
  last: number;
  ended: boolean;
  /** the browser answered the ask to stream it, with what it had buffered: before that, an end says nothing */
  ready: boolean;
  /** the browser would not hand its body over as it streams: Playwright's own read is the fallback */
  unread?: boolean;
  /** taken by an exchange */
  claimed?: boolean;
  /** what the browser says it received, decoded, whether or not it hands the pieces over */
  size?: number;
  /** its loading failed: what came is not all of it */
  failed?: boolean;
}

/**
 * Keep a piece of a stream up to `MAX_BODY_BYTES`, and answer the part kept: a piece that crosses the
 * cap keeps what came before it, and the stream is marked as past the cap (`bytes` infinite) from then on.
 */
export function keepPiece(s: Streaming, buf: Buffer): Buffer {
  if (s.bytes === Number.POSITIVE_INFINITY) return buf.subarray(0, 0);
  const room = MAX_BODY_BYTES - s.bytes;
  const kept = buf.byteLength > room ? buf.subarray(0, room) : buf;
  if (kept.byteLength) s.chunks.push(kept);
  s.bytes = buf.byteLength > room ? Number.POSITIVE_INFINITY : s.bytes + buf.byteLength;
  return kept;
}

/**
 * A page's event streams, read as they arrive on a DevTools session of the run's own: Playwright's
 * `text()` of a response settles only once its body has ended, which a stream may never do, and it
 * never reads an EventSource's. Each stream's pieces are kept up to `MAX_BODY_BYTES`; the page itself
 * is not touched and gets every byte as before.
 */
export async function streamTap(ctx: Pick<BrowserContext, "newCDPSession">, page: Page) {
  const cdp = await ctx.newCDPSession(page);
  const methods = new Map<string, string>();
  const sent = sentLog(cdp);
  const streams = new Map<string, Streaming>();
  const decoders = new Map<string, TextDecoder>();
  const add = (id: string, data: string | undefined) => {
    const s = streams.get(id);
    if (!s || !data) return;
    const kept = keepPiece(s, Buffer.from(data, "base64"));
    if (kept.byteLength && carriesField(decoders.get(id)!.decode(kept, { stream: true }))) s.last = Date.now();
  };
  /**
   * A short stream can be over before the ask to follow it reaches a busy browser, which then refuses it.
   * It still holds the body and has said how long it is, so one within the cap is read whole. True when it was:
   * never one whose length was not said, that failed, or that its reader has let go of (`drop`) meanwhile.
   */
  const finished = async (requestId: string, s: Streaming) => {
    for (const end = Date.now() + 1000; !s.ended && Date.now() < end; ) await sleep(20);
    if (!s.ended || s.failed || s.size === undefined || s.size > MAX_BODY_BYTES) return false;
    if (streams.get(requestId) !== s) return false;
    const r = await cdp.send("Network.getResponseBody", { requestId });
    add(requestId, r.base64Encoded ? r.body : Buffer.from(r.body).toString("base64"));
    return true;
  };
  cdp.on("Network.requestWillBeSent", (e) => void methods.set(e.requestId, e.request.method));
  cdp.on("Network.responseReceived", (e) => {
    const method = methods.get(e.requestId) ?? "GET";
    if (!isEventStream(e.response.mimeType) && !isEventStream(e.response.headers["content-type"])) return;
    const s: Streaming = {
      url: e.response.url,
      method,
      chunks: [],
      bytes: 0,
      start: Date.now(),
      last: Date.now(),
      ended: false,
      ready: false,
      claimed: false,
    };
    streams.set(e.requestId, s);
    decoders.set(e.requestId, new TextDecoder());
    cdp.send("Network.streamResourceContent", { requestId: e.requestId }).then(
      (r) => {
        add(e.requestId, r.bufferedData);
        s.ready = true;
      },
      async () => {
        s.unread = !(await finished(e.requestId, s).catch(() => false));
        s.ready = true;
      },
    );
  });
  cdp.on("Network.dataReceived", (e) => {
    const s = streams.get(e.requestId);
    if (s) s.size = (s.size ?? 0) + e.dataLength;
    add(e.requestId, e.data);
  });
  const done = ({ requestId }: { requestId: string }) => {
    methods.delete(requestId);
    const s = streams.get(requestId);
    if (s) s.ended = true;
  };
  cdp.on("Network.loadingFinished", done);
  cdp.on("Network.loadingFailed", (e) => {
    const s = streams.get(e.requestId);
    if (s) s.failed = true;
    done(e);
  });
  await cdp.send("Network.enable");
  return {
    sent,
    /** the stream answering this request, once the session has seen its response (up to a second later) */
    async find(method: string, url: string): Promise<Streaming | undefined> {
      for (const end = Date.now() + 1000; Date.now() < end; await sleep(20))
        for (const s of streams.values())
          if (s.claimed === false && s.method === method && s.url === url) {
            s.claimed = true;
            return s;
          }
      return undefined;
    },
    /** let go of a stream's pieces once read */
    drop(s: Streaming) {
      for (const [id, x] of streams)
        if (x === s) {
          streams.delete(id);
          decoders.delete(id);
        }
    },
  };
}
type StreamTap = Awaited<ReturnType<typeof streamTap>>;

/**
 * Read a tapped stream until it ends or a bound (stream.ts) stops it, or `stop` resolves (the run is
 * done with it), or `until`, the run's deadline, comes. The body is what arrived, the bound its
 * `truncated`; undefined when the browser would not stream it after all.
 */
export async function readTapped(
  s: Streaming,
  until: number,
  stop: Promise<unknown>,
): Promise<{ body: string; truncated?: string } | undefined> {
  let stopped = false;
  void stop.then(() => (stopped = true));
  let cut: StreamCut | undefined;
  for (;;) {
    const now = Date.now();
    if (s.unread) return undefined;
    // the cap before the end: a stream that ended after passing it was still read only in part
    if (s.bytes === Number.POSITIVE_INFINITY) cut = "bytes";
    else if (s.ended && s.ready) break;
    else if (stopped || now >= until) cut = "ended";
    else if (now - s.start >= STREAM_MAX_MS) cut = "time";
    else if (now - s.last >= STREAM_IDLE_MS) cut = "idle";
    if (cut) break;
    await sleep(50);
  }
  return {
    body: Buffer.concat(s.chunks).toString("utf8"),
    ...(cut ? { truncated: streamCut(cut, Date.now() - s.start) } : {}),
  };
}
/**
 * Leave a page for about:blank in an attached browser, where the back/forward cache is on (a browser
 * api-anything launches has it off): a document left by a plain navigation is kept, frozen, and what
 * its pagehide handler sends can come after the run has stopped waiting for it (seen: a handler that
 * takes 400 ms). Replaced, its history entry is gone, so it cannot be kept and it unloads first.
 */
async function replaceWithBlank(p: Page): Promise<void> {
  const left = p.waitForURL("about:blank", { timeout: SEAL_MS });
  // the navigation ends the call it starts: its rejection says nothing
  void p.evaluate(() => location.replace("about:blank")).catch(() => {});
  await left;
}

export interface TriggerOptions {
  url: string;
  steps?: TriggerStep[];
  /** open this page first, then reach `url` by an in-app navigation so SPAs fire their XHRs */
  softFrom?: string;
  profileDir: string;
  /**
   * requests it matches are aborted before leaving the browser (in any tab the run opens) and
   * recorded with aborted:true; `acting` is true once the page has loaded and the steps run, and
   * false again while the page is a bot challenge's interstitial (its own verify POSTs must go
   * through, or it never reloads). A WebSocket message the page sends is asked as resourceType
   * "websocket", method "SEND". For a hop of a redirect, `via` is the request its chain started from.
   */
  intercept?: (e: Exchange, acting: boolean, via?: Exchange) => boolean;
  /**
   * the op's own request: the run waits for one to answer (up to the budget), then ends after a
   * short settle instead of waiting for the whole page to go quiet
   */
  match?: (e: Exchange) => boolean;
  /**
   * asked without a `match`, once the page is quiet: whether the run has to go on (up to the budget) for
   * one of the requests still unanswered (`open`). A request open for a few seconds is given up otherwise.
   */
  needs?: (exchanges: Exchange[], open: Exchange[]) => boolean;
  /**
   * whether to accept a confirm() a page of the run shows once its steps run (`step`: the step
   * running, -1 before the first). Without it, and before the steps or after the run, a confirm is
   * dismissed. Alerts and prompts are always dismissed, and leaving a page (beforeunload) accepted.
   */
  confirm?: (a: { message: string; origin: string; step: number }) => boolean;
  /** extra wait after the network first goes quiet (default 300) */
  settleMs?: number;
  /** overall budget; also the per-action Playwright timeout (default TRIGGER_BUDGET_MS) */
  timeoutMs?: number;
  /** attached (API_ANYTHING_CDP) only: the stored cookies the run may carry, put into api-anything's context first */
  jar?: StoredCookie[];
  /**
   * the run is of the user's own spec, or of a page they named themselves: with
   * API_ANYTHING_CDP_SESSIONS=user it is in the attached browser's own context, in a tab of
   * api-anything's, with the sign-ins that browser holds and no `jar`
   */
  own?: boolean;
  /**
   * the run learns or performs a write. In the user's own context that is refused, as is a read whose
   * steps act on the page: the guard there is on the run's own tabs, one by one, which cannot be
   * promised to hold (`unguardedRefused`). The socket guard is never installed there for the same
   * reason: only a write's guard drops a send.
   */
  write?: boolean;
}

/** A step that acts on the page: what a run's guard is there to contain. A wait and a load do nothing a visit does not. */
const acts = (s: TriggerStep) => s.action !== "wait" && s.action !== "goto";

/**
 * A run's whole budget: the browser's start, the page's load, a challenge's wait and the steps. The
 * bundled specs' step waits add up to 7 s at most, and a test holds every one of them to a third of this.
 */
export const TRIGGER_BUDGET_MS = 30_000;

/** How long a soft navigation is given to show its first request or a new address before the page is taken for unrouted. */
const SOFT_ROUTE_GRACE_MS = 1000;

/** Whether a failed load of `url` says another navigation to that same address interrupted it. */
export function takenOver(message: string, url: string): boolean {
  const other = /interrupted by another navigation to "([^"]+)"/.exec(message)?.[1];
  return !!other && URL.canParse(other) && URL.canParse(url) && new URL(other).href === new URL(url).href;
}

/** A page load that treats "this URL is a download" as loaded (the request is still captured). */
async function goto(page: Page, url: string, referer?: string): Promise<void> {
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", ...(referer ? { referer } : {}) });
  } catch (e) {
    if (!/Download is starting|net::ERR_ABORTED/.test((e as Error).message))
      throw new PageUnreachable((e as Error).message);
  }
}

async function runStep(page: Page, s: TriggerStep): Promise<void> {
  const need = (v: string | undefined, what: string) => {
    if (!v) throw new Error(`trigger step "${s.action}" needs ${what}`);
    return v;
  };
  switch (s.action) {
    case "click":
      return page.click(need(s.selector, "a selector"));
    case "fill": {
      const selector = need(s.selector, "a selector");
      // asked of the page, not the selector: a password typed here would be saved in the spec
      const field = await page.waitForSelector(selector, { state: "attached" });
      const secret = await field
        .evaluate((el, names) => {
          const f = el instanceof HTMLLabelElement && el.control ? el.control : el;
          const auto = (f.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/);
          return f.getAttribute("type")?.toLowerCase() === "password" || auto.some((t) => names.includes(t));
        }, SIGN_IN_AUTOCOMPLETE)
        .finally(() => field.dispose());
      if (secret)
        throw new Error(`trigger step fills a password or one-time-code field (${selector}): ${SIGN_IN_REFUSAL}`);
      // by selector, as before: an app that re-renders the input between the two finds the new one
      return page.fill(selector, s.value ?? "");
    }
    case "file": {
      // a learning placeholder, never the caller's bytes: the write guard aborts it, and the learner
      // keeps only the field the browser put the file in
      const selector = need(s.selector, "a selector");
      return page.setInputFiles(selector, {
        name: "placeholder.png",
        mimeType: "image/png",
        buffer: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
          "base64",
        ),
      });
    }
    case "press":
      return s.selector ? page.press(s.selector, need(s.value, "a key")) : page.keyboard.press(need(s.value, "a key"));
    case "wait": {
      // A condition, not a sleep: return as soon as the page shows what the step asked for.
      if (s.selector) {
        await page.waitForSelector(s.selector, {
          state: s.state ?? "visible",
          ...(s.ms !== undefined ? { timeout: s.ms } : {}),
        });
      } else if (s.value) {
        const text = s.value;
        await page.waitForFunction((t: string) => (document.body?.innerText ?? "").includes(t), text, {
          timeout: s.ms ?? 15_000,
          polling: 100,
        });
      } else await page.waitForTimeout(s.ms ?? 1000);
      return;
    }
    case "goto":
      return goto(page, need(s.value ?? s.selector, "a url in value"));
  }
}

/**
 * Answer a native dialog. A page waits on one, and Playwright leaves it to the listener once there
 * is one: every dialog gets an answer, or the page hangs.
 */
const answer = (d: Dialog, accept: boolean) => void (accept ? d.accept() : d.dismiss()).catch(() => {});

/** The request body as the server gets it: a gzip/deflate/br-encoded body (YouTube's innertube) decoded. */
function requestBody(req: Request): string | undefined {
  const enc = (req.headers()["content-encoding"] ?? "").toLowerCase();
  const buf = enc ? req.postDataBuffer() : null;
  if (buf) {
    const bound = { maxOutputLength: MAX_BODY_BYTES };
    try {
      return (
        enc.includes("gzip")
          ? gunzipSync(buf, bound)
          : enc.includes("br")
            ? brotliDecompressSync(buf, bound)
            : inflateSync(buf, bound)
      ).toString("utf8");
    } catch {
      /* not really encoded: fall through */
    }
  }
  return req.postData() ?? undefined;
}

/** Load the trigger in the browser and return every exchange it caused, with bodies and cookies. */
export const runTrigger = (o: TriggerOptions): Promise<CaptureResult> => notingLoss(() => trigger(o));

async function trigger(o: TriggerOptions): Promise<CaptureResult> {
  // before anything is opened: nothing was sent
  if (o.own && userSessions() && (o.write || o.steps?.some(acts))) throw unguardedRefused(!!o.write);
  const timeout = o.timeoutMs ?? TRIGGER_BUDGET_MS;
  const deadline = Date.now() + timeout;
  let using = hold();
  let uncarry = () => {};
  const release = () => {
    uncarry();
    using();
  };
  let ctx: BrowserContext;
  let page: Page;
  let tabs: Tabs | undefined;
  let routedBefore: number;
  try {
    for (let fresh = false; ; fresh = true) {
      const opening = openBrowser(o);
      const entry = current;
      ctx = await opening;
      if (!o.intercept || theirs.has(ctx)) break;
      try {
        await socketRoute(ctx);
        break;
      } catch (e) {
        if (fresh || !entry) throw e;
        // nothing is open yet: leave this browser to the runs in it, and take the next one
        retired = entry;
        using();
        while (current === entry && Date.now() < deadline) await sleep(50);
        using = hold();
      }
    }
    uncarry = await seed(ctx, o.url, o.jar, Math.max(0, deadline - Date.now()));
    // a guarded run does not start without the browser's record of who opens which tab
    if (o.intercept) tabs = await tabsOf(ctx);
    // before the page exists: one being created as the context's first route goes in is never intercepted
    if (o.intercept && !theirs.has(ctx)) {
      const c = ctx;
      const passOn = (route: Route) => route.fallback();
      const end = uncarry;
      uncarry = () => {
        end();
        void c.unroute("**/*", passOn).catch(() => {});
      };
      await routeAll(c, passOn);
    }
    routedBefore = routings.get(ctx) ?? 0;
    page = await openTab(ctx);
  } catch (e) {
    release();
    throw e;
  }
  // The user's own context holds their tabs: nothing of the run is installed on it. The run listens
  // to, routes and answers its own pages one by one.
  const perPage = theirs.has(ctx);
  // the run's budget counts from its start: time spent waiting for the profile is not given again
  page.setDefaultTimeout(Math.max(1, deadline - Date.now()));

  const exchanges: Exchange[] = [];
  let acting = false;
  // The guard reads what a page sent, and what it throws on (a body nested too deep to walk) it has
  // not judged: that request does not leave. Unheard, the throw would reject a route's handler, or
  // raise in the DevTools listener, and end the process with the request still paused.
  const intercept =
    o.intercept &&
    ((e: Exchange, steps: boolean, via?: Exchange) => {
      try {
        return o.intercept!(e, steps, via);
      } catch {
        return true;
      }
    });
  // Set when the run ends: from then on nothing its pages send may leave.
  let sealed = false;
  /** each guarded page's tap, once attached (undefined when that failed) */
  const taps = new Map<Page, Promise<Tap | undefined>>();
  /** the DevTools targets of the pages the run holds, closed ones included */
  const held = new Set<string>();
  const cover = (p: Page) => {
    if (!intercept || taps.has(p)) return;
    const drop = (ex: Exchange, routed: boolean, via?: Exchange) => {
      // What a route will see is the route's to judge, until the run ends: then this is the last word.
      if (routed && !sealed) return false;
      // Once sealed everything is stopped, but only what the guard itself stops joins the capture:
      // a write a page sends as it leaves can be learned, the rest of a closing page's traffic is noise.
      if (!intercept(ex, acting, via)) return sealed;
      exchanges.push({ ...ex, id: exchanges.length + 1, aborted: true });
      return true;
    };
    const attached = tap(ctx, p, drop).then(
      (t) => {
        held.add(t.id);
        return t;
      },
      () => undefined,
    );
    taps.set(p, attached);
  };
  /**
   * The open tabs that pages of the run opened (and the tabs those opened, through closed ones too)
   * which the run does not hold: Playwright has not reported them yet, or reported them when their
   * opener was already closed.
   */
  const strays = () => {
    if (!tabs) return [];
    const kin = new Set(held);
    for (let n = -1; n !== kin.size; ) {
      n = kin.size;
      for (const [id, opener] of tabs.openerOf) if (kin.has(opener)) kin.add(id);
    }
    return [...kin].filter((id) => !held.has(id));
  };
  /**
   * Whether a tab that has no page yet can be this run's, with the record brought up to date first
   * (so that a tab the browser has only just opened is in it). When the browser cannot be asked, or
   * does not answer in time, it can: the request is waiting on this, and so is its tab.
   */
  const mayOwnNewTab = async () => {
    const asked = tabs?.sync().then(() => true);
    return !asked || !(await within(asked, false)) || strays().length > 0;
  };

  /** the native dialogs the run's pages showed */
  const dialogs: SeenDialog[] = [];
  /** the trigger step running: -1 before the first */
  let step = -1;
  /** set as the run ends: no confirm is accepted from then on */
  let over = false;
  const onDialog = (d: Dialog) => {
    const type = d.type() as SeenDialog["type"];
    const message = d.message();
    const origin = URL.parse(d.page()?.url() ?? "")?.origin ?? "null";
    const accepted =
      type === "beforeunload" || (type === "confirm" && acting && !over && !!o.confirm?.({ message, origin, step }));
    dialogs.push({ type, message, origin, step, accepted });
    answer(d, accepted);
  };
  page.on("dialog", onDialog);

  /** each page of the run's stream tap, once attached (undefined when that failed) */
  const streamTaps = new Map<Page, Promise<StreamTap | undefined>>();
  const watchStreams = (p: Page) => {
    if (!streamTaps.has(p))
      streamTaps.set(
        p,
        streamTap(ctx, p).catch(() => undefined),
      );
  };
  // This run's pages: its own and any popup they open. The context is shared with concurrent runs.
  const own = new Set<Page>([page]);
  const ownerOf = (req: Request): Page | undefined => {
    try {
      return req.frame().page();
    } catch {
      return undefined; // a service worker's request, or a new tab's first navigation (its page comes later)
    }
  };
  /** pages found to be no stray of the run: not asked about again (who opened a tab does not change) */
  const foreign = new WeakSet<Page>();
  /** Whether a page is one of the run's strays, by its target: Playwright's opener() is null once the opener closed. */
  const stray = async (p: Page) => {
    if (!strays().length || foreign.has(p)) return false;
    const cdp = await ctx.newCDPSession(p).catch(() => undefined);
    const id = (await cdp?.send("Target.getTargetInfo").catch(() => undefined))?.targetInfo.targetId;
    void cdp?.detach().catch(() => {});
    if (!id) return false; // already closing: nothing left of it to guard
    const yes = strays().includes(id);
    if (!yes) foreign.add(p);
    return yes;
  };
  const adopt = async (p: Page | undefined) => {
    if (!p || own.has(p)) return !!p;
    const opener = await p.opener().catch(() => null);
    if ((opener && own.has(opener)) || (await stray(p))) {
      own.add(p);
      cover(p);
      watchStreams(p);
      p.on("dialog", onDialog);
    }
    return own.has(p);
  };
  const mine = (req: Request) => {
    const p = ownerOf(req);
    return !!p && own.has(p);
  };

  /** top-level documents of the run's first page, in order */
  const docs: Exchange[] = [];
  /** response bodies being read, so a guard can wait for the latest document's */
  const bodies = new Map<Exchange, Promise<unknown>>();
  /** every URL the first page's main frame had, history API changes included (an SPA's pushState) */
  const locations = new Set<string>();
  const onNavigated = (f: Frame) => void (f === page.mainFrame() && locations.add(f.url()));
  page.on("framenavigated", onNavigated);
  const byReq = new Map<Request, Exchange>();
  const reads: Promise<unknown>[] = [];
  const pending = new Map<Request | Exchange, number>();
  /** exchanges Playwright did not report, joined from the page's own session: its report can still come, late */
  const unreported = new Set<Exchange>();
  const sentAt = new WeakMap<Exchange, number>();
  /** requests no answer will come to: they failed, or their page is gone */
  const dead = new Set<Exchange>();
  // Resolves when the first page starts its next document: the old one's requests never finish then.
  let navigated = () => {};
  let nextDoc = new Promise<void>((r) => (navigated = r));
  const hits = new Map<string, number>();
  let lastActivity = Date.now();

  const describe = (req: Request): Exchange => ({
    id: 0,
    resourceType: req.resourceType(),
    request: { method: req.method(), url: req.url(), headers: req.headers(), body: requestBody(req) },
    ...(req.redirectedFrom() ? { redirected: true } : {}),
  });
  const record = (req: Request): Exchange => {
    let ex = byReq.get(req);
    if (!ex) {
      const sent = describe(req);
      ex = [...unreported].find((e) => sameRequest(e, sent));
      if (ex) unreported.delete(ex);
      else {
        ex = { ...sent, id: exchanges.length + 1 };
        exchanges.push(ex);
        sentAt.set(ex, performance.now());
      }
      byReq.set(req, ex);
    }
    return ex;
  };
  // Never let one stuck body read (streams, long-poll) hold the whole capture.
  const bounded = (p: Promise<unknown>) =>
    reads.push(Promise.race([p, new Promise((r) => setTimeout(r, Math.max(0, deadline - Date.now())).unref())]));
  /** A new tab's aborted first navigation joins the capture once its page shows the tab was this run's. */
  const claim = async (req: Request) => {
    for (const end = Date.now() + 2000; !ownerOf(req) && Date.now() < end; ) await sleep(50);
    if (await adopt(ownerOf(req))) record(req).aborted = true;
  };

  const onRequest = (req: Request) => {
    if (!mine(req)) return;
    const ex = record(req);
    if (req.isNavigationRequest() && req.frame() === page.mainFrame()) {
      docs.push(ex);
      // A challenge's verify POST, cut off by the reload it triggered, would hold "quiet" and the body reads.
      for (const r of pending.keys()) if (r !== req) pending.delete(r);
      for (const e of exchanges) if (e !== ex) dead.add(e);
      navigated();
      nextDoc = new Promise<void>((r) => (navigated = r));
    }
    // allHeaders() is what went on the wire: cookie, sec-fetch-*, origin, referer.
    bounded(
      req.allHeaders().then(
        (h) => (ex.request.headers = h),
        () => {},
      ),
    );
    const u = URL.parse(req.url());
    const endpoint = u ? `${req.method()} ${u.origin}${u.pathname}` : req.url();
    const n = (hits.get(endpoint) ?? 0) + 1;
    hits.set(endpoint, n);
    if (LONG_LIVED.has(req.resourceType()) || n > REPEATS) return;
    pending.set(req, Date.now());
    lastActivity = Date.now();
  };
  const onDone = (req: Request) => {
    if (pending.delete(req)) lastActivity = Date.now();
  };
  const onFailed = (req: Request) => {
    const ex = byReq.get(req);
    if (ex) {
      dead.add(ex);
      if (!ex.aborted) ex.failed = req.failure()?.errorText || "failed";
    }
    onDone(req);
  };
  /** event streams being read, each to its own bound (stream.ts), and how to stop each one sooner */
  const streamReads: Promise<unknown>[] = [];
  const streamStops = new Map<Exchange, () => void>();
  const readStream = async (res: Response, ex: Exchange): Promise<{ body?: string; truncated?: string }> => {
    let stop = () => {};
    const stopped = new Promise<void>((r) => (stop = r));
    streamStops.set(ex, stop);
    const owner = ownerOf(res.request());
    const t = owner && (await streamTaps.get(owner));
    const s = await t?.find(res.request().method(), res.url());
    const tapped = s && (await readTapped(s, deadline, stopped));
    if (s) t!.drop(s);
    if (tapped) return tapped;
    // Playwright's own read buffers the whole body with no cap on its size (a frame of another site's
    // process streams past the page's session): no stream is read that way, and the exchange says so
    return { truncated: streamCut("unread", 0) };
  };
  // Bodies must be read here: after the next navigation the browser discards them.
  const onResponse = (res: Response) => {
    if (!mine(res.request())) return;
    const ex = record(res.request());
    // a stream is not "still loading": it is read on its own, to its bound
    const streamed = isEventStream(res.headers()["content-type"]);
    if (streamed && pending.delete(res.request())) lastActivity = Date.now();
    const read = (async () => {
      const headers = await res.allHeaders().catch(() => res.headers());
      const contentType = headers["content-type"] ?? "";
      if (streamed) {
        const { body, truncated } = await readStream(res, ex);
        ex.response = { status: res.status(), headers, body, contentType, ...(truncated ? { truncated } : {}) };
        return;
      }
      const body = NO_BODY.has(ex.resourceType) ? undefined : await res.text().catch(() => undefined);
      ex.response = { status: res.status(), headers, body, contentType };
    })();
    bodies.set(ex, read);
    if (streamed) {
      streamReads.push(read.catch(() => {}));
      return;
    }
    // a body its document outlives by 2 s is not coming (Playwright never settles it)
    const gone = nextDoc.then(() => sleep(2000));
    bounded(Promise.race([read, gone]));
  };
  /** adoptions under way: a tab that has just been reported is not in `own` yet */
  const adopting = new Set<Promise<unknown>>();
  const onPage = (p: Page) => {
    const a = adopt(p).catch(() => {});
    adopting.add(a);
    void a.then(() => adopting.delete(a));
  };

  // The latest top-level document of this run's first page, when it is a bot challenge's interstitial.
  const walled = () => {
    const d = docs.at(-1);
    return (
      !!d?.response &&
      !!botWall({ status: d.response.status, headers: d.response.headers, body: d.response.body ?? "" })
    );
  };
  /** walled(), once the latest document's body is in (bounded: a stuck read is not a wall) */
  const walledNow = async () => {
    const d = docs.at(-1);
    if (d && !d.response) await Promise.race([bodies.get(d), sleep(3000)]);
    return walled();
  };
  // A JS challenge solves itself by POSTing a proof (AWS WAF's mp_verify, Cloudflare's
  // challenge-platform), then reloads: while it is on screen, the steps are not acting yet.
  const actingNow = async () => acting && !(await walledNow());
  /** requests the guard has been asked about and not answered yet */
  let deciding = 0;
  // Context-wide, so a popup the run opens is covered too; other runs' requests pass through.
  const guard = intercept
    ? async (route: Route) => {
        deciding++;
        try {
          const req = route.request();
          const owner = ownerOf(req);
          // A new tab's first navigation is routed before its page exists, and Playwright reports
          // the page only once that navigation commits: waiting for the owner would wait forever.
          // The browser says who opened each tab, though not which tab a request is from: the
          // request is judged as this run's own unless the run has no stray tab. Two runs opening
          // a tab at the same moment cannot be told apart, and then stopping the other run's tab
          // is the lesser harm.
          const orphan = !owner && !req.serviceWorker();
          if (orphan ? !(await mayOwnNewTab()) : !(await adopt(owner))) return await route.fallback();
          const ex = orphan ? describe(req) : record(req);
          if (!intercept(ex, await actingNow())) return await route.fallback();
          ex.aborted = true;
          if (orphan) bounded(claim(req));
          return await route.abort();
        } finally {
          deciding--;
        }
      }
    : undefined;

  const listen = (p: Page) => {
    p.on("request", onRequest);
    p.on("requestfinished", onDone);
    p.on("requestfailed", onFailed);
    p.on("response", onResponse);
    p.on("popup", onPopup);
  };
  /**
   * A tab a page of the run opened in the user's context: the run's own from the moment the browser
   * reports it, which is after its first navigation. What it sent before that passed no guard, which
   * is why no run that acts on a page is in that context.
   */
  const onPopup = (p: Page) => {
    if (own.has(p)) return;
    own.add(p);
    tabsIn(ctx).add(p);
    p.on("dialog", onDialog);
    listen(p);
    cover(p);
    watchStreams(p);
    void ownSession(ctx, p).catch(() => {});
    if (guard) void p.route("**/*", guard).catch(() => {});
  };
  if (perPage) listen(page);
  else {
    ctx.on("page", onPage);
    ctx.on("request", onRequest);
    ctx.on("requestfinished", onDone);
    ctx.on("requestfailed", onFailed);
    ctx.on("response", onResponse);
  }

  const quiet = () =>
    ![...pending.values()].some((t) => Date.now() - t < LONG_MS) && Date.now() - lastActivity >= QUIET_MS;
  /**
   * Take in what Playwright did not report (sent.ts), and how many there were. Only a run with no guard can have
   * any, once another run's guard has turned routing on: a guarded one has had it on since before its page.
   */
  const joinUnreported = async () => {
    if (intercept || (routings.get(ctx) ?? 0) === routedBefore) return 0;
    const left = () => Math.max(0, deadline - Date.now());
    const logs = await Promise.all([...own].map((p) => within(Promise.resolve(streamTaps.get(p)), undefined, left())));
    const lost = missing(
      logs.flatMap((t) => t?.sent ?? []),
      exchanges,
    );
    for (const s of lost) {
      const ex: Exchange = {
        id: 0,
        resourceType: s.resourceType,
        request: s.request,
        ...(s.redirected ? { redirected: true } : {}),
      };
      // where it was sent: what a later request took from its answer is told by the order
      const next = exchanges.findIndex((e) => (sentAt.get(e) ?? 0) > s.at);
      exchanges.splice(next < 0 ? exchanges.length : next, 0, ex);
      for (const [i, e] of exchanges.entries()) e.id = i + 1;
      sentAt.set(ex, s.at);
      unreported.add(ex);
      pending.set(ex, Date.now());
      lastActivity = Date.now();
      const answer = async () => {
        while (!s.ended && !dead.has(ex) && !isEventStream(s.response?.contentType) && left()) await sleep(50);
        if (isEventStream(s.response?.contentType)) ex.response = { ...s.response!, truncated: streamCut("unread", 0) };
        else if (s.ended) {
          const got = await s.read();
          if (!ex.response) Object.assign(ex, got);
          if (got.failed) dead.add(ex);
        }
        unreported.delete(ex);
        if (pending.delete(ex)) lastActivity = Date.now();
      };
      const read = answer();
      // the first log is the run's first page's
      if (s.top && logs[0]?.sent.includes(s)) {
        docs.push(ex);
        docs.sort((a, b) => a.id - b.id);
        bodies.set(ex, read);
      }
      bounded(read);
    }
    return lost.length;
  };
  const idle = async (capMs = timeout) => {
    const end = Math.min(deadline, Date.now() + capMs);
    do while (Date.now() < end && !quiet()) await sleep(50);
    while ((await joinUnreported()) && Date.now() < end);
  };
  const answered = () => exchanges.some((e) => o.match!(e) && (e.response || e.aborted));
  /** sent, and still without an answer that was read; an event stream is read to its own bounds instead */
  const open = () => exchanges.filter((e) => !e.response && !e.aborted && !dead.has(e) && !streamStops.has(e));
  /** whether an answer still out may be the one a run without a `match` is for */
  const needed = () => !o.match && Date.now() < deadline && !!o.needs?.(exchanges, open());
  let dropSocketSends: (() => void) | undefined;
  const waitForData = async () => {
    if (o.match) {
      // The op's own request answering is the signal; then a short settle.
      // A page quiet for a few seconds without it is not going to send it (a login wall, a 404 page).
      // One that sent it and has no answer yet is only slow (a busy machine, an API that takes 4 s).
      const givenUp = () => quiet() && Date.now() - lastActivity > MATCH_GRACE_MS && !open().some(o.match!);
      while (Date.now() < deadline && !answered() && !givenUp()) await sleep(50);
      await sleep(o.settleMs ?? 300);
      await idle(3000);
      return;
    }
    await idle();
    await sleep(o.settleMs ?? 300);
    await idle();
    if (!exchanges.some((e) => e.resourceType === "xhr" || e.resourceType === "fetch")) {
      const end = Math.min(deadline, Date.now() + FIRST_XHR_MS);
      while (Date.now() < end && !exchanges.some((e) => e.resourceType === "xhr" || e.resourceType === "fetch"))
        await sleep(50);
      await idle();
    }
    // An answer that comes late can be what the page needed to send the next request (an id looked up for it).
    while (needed()) {
      while (needed()) await sleep(50);
      await sleep(o.settleMs ?? 300);
      await idle();
    }
  };
  /** Wait (bounded) for a challenge interstitial to solve itself; true when a real document replaced it. */
  const outwait = async () => {
    if (!(await walledNow())) return false;
    const end = Math.min(deadline, Date.now() + CHALLENGE_WAIT_MS);
    const seen = docs.length;
    while (Date.now() < end && (docs.length === seen || !docs.at(-1)!.response || walled())) await sleep(100);
    return docs.length > seen && !walled();
  };

  /** Nothing of the run is left open: neither a page it holds nor a stray tab. */
  const gone = () => [...own].every((p) => p.isClosed()) && !strays().length;
  /**
   * The end of a run, as one sequence; true when every page of the run is known to be closed.
   * A guarded run's pages are emptied before they are closed, with their sessions and the guards
   * still live. A page that is being closed still sends (its pagehide handlers fire a beacon, a
   * client re-sends what the guard just failed), and by then nothing stops it: Playwright calls no
   * route handler for a page once close() was called, and Chrome sends a request that is paused in
   * a session on to the network when the session detaches. So each page goes to about:blank under
   * the seal first: its document unloads here, what it sends last fails, and the page that is
   * closed afterwards has nothing left to send. A tab of the run that has no page (Playwright has
   * not reported it, or its opener was closed by the time it did) is closed through the browser.
   * Pages keep being adopted meanwhile, and this goes round until there is nothing new; no round
   * starts after 15 s, but one under way runs its waits out. Each wait has its own 5 s: for the adoptions and taps under way, for
   * a page to be emptied and for its tap's answers, for the browser's list of tabs, for a stray
   * to close; and after the rounds, for each page's close(). The wait for the guard's requests
   * in flight ends with the rounds. A page that will not be emptied or closed does not hold the
   * run: the caller then leaves the guards in place.
   */
  const closePages = async (): Promise<boolean> => {
    if (guard) {
      sealed = true;
      const tapOf = (p: Page) => within(Promise.resolve(taps.get(p)), undefined);
      const emptied = new Set<Page>();
      for (let end = Date.now() + 3 * SEAL_MS; Date.now() < end; ) {
        // an attached browser that went away has no tab left to empty, and reports none closing
        if (inAttached(ctx) && !ctx.browser()?.isConnected()) break;
        await within(Promise.all([...adopting, ...taps.values()]), []);
        const fresh = [...own].filter((p) => !emptied.has(p) && !p.isClosed());
        for (const p of fresh) {
          emptied.add(p);
          // A round trip through the new document, then (in `answered`) through the browser: the old one has
          // unloaded by then, and nearly always what it sent as it did has been paused and failed.
          const blank = (inAttached(ctx) ? replaceWithBlank(p) : p.goto("about:blank", { timeout: SEAL_MS })).then(
            () => true,
          );
          if (await within(blank, false))
            await within(
              p.evaluate(() => 0),
              0,
            );
          await within(Promise.resolve((await tapOf(p))?.answered()), undefined);
        }
        if (fresh.length) {
          await sleep(LATE_MS);
          end += LATE_MS; // it takes nothing from the time a page that comes meanwhile gets
          await Promise.all(fresh.map(async (p) => within(Promise.resolve((await tapOf(p))?.answered()), undefined)));
          // a popup that came meanwhile is the run's own once its guard is on, and no stray to close as it is
          await within(Promise.all([...adopting, ...taps.values()]), []);
        }
        while (deciding > 0 && Date.now() < end) await sleep(20);
        // Through the browser's own session: a stray has no page to close it by, and the page
        // that opened it may be gone.
        await within(Promise.resolve(tabs?.sync()), undefined);
        const lost = strays();
        for (const id of lost) await within(Promise.resolve(tabs?.close(id)), undefined);
        if (!fresh.length && !lost.length) break;
        if (lost.length) await sleep(20); // until the browser reports them gone
      }
    }
    await Promise.all([...own].map((p) => within(p.close(), undefined)));
    return gone();
  };

  try {
    if (guard) await (perPage ? page.route("**/*", guard) : routeAll(ctx, guard));
    // A chat "send" goes over an open socket, where no HTTP route sees it; a popup's socket too.
    if (intercept && !perPage) dropSocketSends = await guardSockets(ctx, (ex) => intercept(ex, acting));
    // in place before the first document, so that what it defers (fetchLater) passes through it
    cover(page);
    // and so is the stream tap, so that a stream the first document opens is read from its start
    watchStreams(page);
    await within(Promise.resolve(streamTaps.get(page)), undefined);
    if (intercept && !(await within(Promise.resolve(taps.get(page)), undefined)))
      throw new Error("could not attach the request guard to the page");
    if (o.softFrom) {
      await goto(page, o.softFrom);
      await idle(5000);
      const from = page.url();
      const before = exchanges.length;
      // A link the app rendered goes through its router; otherwise the history API plus popstate,
      // which client routers (React Router, TanStack, Next) listen to. An injected <a> would not be routed.
      const routing = page.evaluate((u) => {
        const link = [...document.querySelectorAll<HTMLAnchorElement>("a[href]")].find(
          (a) => a.href === u && (!a.target || a.target === "_self"),
        );
        if (link) return link.click();
        try {
          history.pushState({}, "", u);
          dispatchEvent(new PopStateEvent("popstate", { state: {} }));
        } catch {
          /* cross-origin: fall through to a plain load */
        }
      }, o.url);
      await within(routing, undefined);
      // A route's first request can lag its click (a handler that waits, a busy machine), and a page that
      // looks quiet at once has not shown yet whether it routed: taken for unrouted, it gets a second
      // load of the same address, which the link's own navigation then interrupts.
      const shown = Math.min(deadline, Date.now() + SOFT_ROUTE_GRACE_MS);
      while (Date.now() < shown && exchanges.length === before && page.url() === from) await sleep(50);
      await idle(5000);
      // ponytail: "fired anything" is the routed signal; a page whose analytics fire on pushState fools it.
      const routed = exchanges.slice(before).some((e) => ["xhr", "fetch", "document"].includes(e.resourceType));
      if (!routed)
        await goto(page, o.url, from).catch(async (e: Error) => {
          // a navigation of the page's own that began later still and took this load over: it is on its
          // way to the same address, so that load is the one to wait for
          if (!takenOver(e.message, o.url)) throw e;
          await page.waitForLoadState("domcontentloaded").catch((x: Error) => {
            throw new PageUnreachable(x.message);
          });
        });
    } else {
      await goto(page, o.url);
    }
    // from here on, the wait below included: a page that marks what it showed as seen does so after it loaded
    acting = true;
    if (o.steps?.length) {
      // steps typed into a challenge interstitial would time out on selectors the real page has
      await outwait();
      // A step can depend on what the page's first requests bring (a cursor, a token).
      // Bounded: a page that keeps polling must still reach its steps.
      await idle(5000);
    }
    // The step the time ran out in: the caller is told, since what the rest would have sent is not missing.
    let cut: number | undefined;
    for (const [i, s] of (o.steps ?? []).entries()) {
      // A step gets what is left of the run's budget, not one of its own: a wait is a timer of the
      // spec's length, and a key press or the look at a field to fill has no timeout at all.
      const left = deadline - Date.now();
      if (left > 0) {
        step = i;
        page.setDefaultTimeout(left);
      }
      // a second more: a step with a timeout of its own (a click whose button is gone) fails with it
      if (left <= 0 || !(await inTime(runStep(page, s), left + 1000))) {
        cut = i;
        break;
      }
    }
    // the quiet that ends the run counts from the last step: a debounced request comes a moment after it
    if (o.steps?.length) lastActivity = Date.now();
    let wait: NonNullable<CaptureResult["wait"]>;
    let storage: Record<string, string>;
    let cookies: CaptureResult["cookies"];
    // Again when the page sent such a request while the last of it was read: a busy machine is that late.
    // So nothing is waited for after the look at what is out, or a request sent meanwhile is missed.
    do {
      await waitForData();
      // A JS challenge (AWS WAF, Cloudflare) solves itself and reloads, often after a second or more:
      // judging now would take the interstitial for the page. Wait (bounded) for a real document.
      if (await outwait()) await waitForData();
      wait = {
        ended: o.match && answered() ? "answered" : Date.now() >= deadline ? "deadline" : "quiet",
        open: pending.size,
        ...(docs.at(-1)?.response ? { status: docs.at(-1)!.response!.status } : {}),
      };
      // Bodies still arriving get a short grace, not the whole budget: a hung long poll is not the data.
      const grace = new Promise((r) => setTimeout(r, Math.min(5000, Math.max(0, deadline - Date.now()))).unref());
      const settled = (async () => {
        for (let n = -1; n !== reads.length; ) {
          n = reads.length;
          await Promise.allSettled(reads);
        }
      })();
      await Promise.race([settled, grace]);
      // Streams are read to their own bounds. With a match only the op's own is waited for: the others
      // stop here, with what they sent so far.
      for (let n = -1; n !== streamReads.length; ) {
        n = streamReads.length;
        for (const [ex, stop] of streamStops) if (o.match && !o.match(ex)) stop();
        await Promise.all(streamReads);
      }
      for (const e of dead) if (!e.response && !e.aborted) e.failed ??= "its page was left";
      // Tokens an SPA keeps in web storage (not the jar); learning turns a request repeating one into a session: ref.
      storage = await within(
        page.evaluate(() =>
          Object.fromEntries(
            [localStorage, sessionStorage]
              .flatMap((s) => Object.keys(s).map((k) => [k, s.getItem(k) ?? ""]))
              .filter(([, v]) => v.length <= 16_384),
          ),
        ),
        {},
      );
      // the user's own context: only what the browser would send to the run's own site is read
      cookies = perPage
        ? ofSite(
            await cookiesFor(ctx, page, siteUrls(o.url, [page.url(), ...exchanges.map((e) => e.request.url)])),
            o.url,
          )
        : siteCookies(await ctx.cookies(), o.url);
      await joinUnreported();
    } while (needed());
    return {
      exchanges,
      cookies,
      finalUrl: page.url(),
      storage,
      locations: [...locations],
      // a copy: what a page shows while the run closes it is not the run's
      ...(dialogs.length ? { dialogs: [...dialogs] } : {}),
      wait,
      ...(cut === undefined ? {} : { cut }),
    };
  } finally {
    over = true;
    page.off("framenavigated", onNavigated);
    for (const from of perPage ? [...own] : [ctx]) {
      from.off("request", onRequest);
      from.off("requestfinished", onDone);
      from.off("requestfailed", onFailed);
      from.off("response", onResponse);
    }
    const lift = async () => {
      if (perPage)
        for (const p of own) {
          p.off("popup", onPopup);
          if (guard) await p.unroute("**/*", guard).catch(() => {});
        }
      else {
        ctx.off("page", onPage);
        if (guard) await ctx.unroute("**/*", guard).catch(() => {});
      }
      dropSocketSends?.();
    };
    // New tabs are still adopted while the run ends: one opened now is the run's to close as well.
    // The pages are closed before the guards are lifted: an open page still sends (a client's
    // retry; Chrome reloads an aborted navigation's error page after a second), and unrouting
    // releases what is paused.
    if (await closePages()) await lift();
    else {
      // Not known to be closed (a hung renderer, a close that failed): the guards stay until the
      // run's pages and its stray tabs are all gone, whichever goes last. That includes the socket
      // guard, though it drops every run's sends: a page that is still open can still write, and
      // time passing is no sign that it cannot. The browser is released regardless.
      unclean = true;
      const retire = () => {
        if (!gone()) return;
        tabs?.watchers.delete(retire);
        void lift();
      };
      tabs?.watchers.add(retire);
      for (const p of own) p.once("close", retire);
    }
    release();
  }
}

const ENDED = { answered: "the op's request answered", quiet: "the page went quiet", deadline: "the time ran out" };
/** "at steps[1]", or before the first step */
export const atStep = (step: number) => (step < 0 ? "before the steps" : `at steps[${step}]`);

/**
 * Why a run stopped waiting, in a line for a failure's reason: how the wait ended, where the page
 * was (origin and path: a query can carry a token) and its document's status, the requests still
 * open, and the dialogs it showed with their answers. Never page text or a cookie or header value.
 */
export function waitReport(c: CaptureResult): string {
  const u = URL.parse(c.finalUrl);
  let where = u ? (u.origin === "null" ? u.protocol : u.origin) + u.pathname : c.finalUrl;
  if (where.length > 120) where = `${where.slice(0, 120)}...`;
  const w = c.wait;
  const parts = [
    `${w ? `${ENDED[w.ended]} ` : ""}on ${where}${w?.status !== undefined ? ` (HTTP ${w.status})` : ""}`,
    ...(w ? [`${w.open} request${w.open === 1 ? "" : "s"} still open`] : []),
  ];
  const seen = c.dialogs ?? [];
  if (seen.length) {
    const said = seen.slice(0, 3).map((d) => `${d.type} ${d.accepted ? "accepted" : "dismissed"} ${atStep(d.step)}`);
    parts.push(`dialogs: ${said.join(", ")}${seen.length > 3 ? ` and ${seen.length - 3} more` : ""}`);
  }
  return parts.join("; ");
}

export interface PageFetchResult {
  status: number;
  headers: Record<string, string>;
  body: string;
  url: string;
  ms: number;
  /** the first answer was a redirect */
  redirected?: boolean;
  /** the body is the part of an event stream read before a bound: why it stopped (stream.ts) */
  truncated?: string;
  /** an answer `file` says is the file: its bytes, and `body` is empty */
  bytes?: Uint8Array;
}

/** A redirect a page got. No method or body when its request began before the page was watched: it may be anyone's. */
interface Redirect {
  method?: string;
  body?: string;
  url: string;
  status: number;
  headers: Record<string, string>;
}

/**
 * The redirect a page's manual fetch() got, read from the page's DevTools session: the page itself is
 * told nothing, not even the status. The page (or another call) may have sent the same request at
 * the same moment; when their redirects differ, which one is this call's cannot be told.
 */
async function redirectOf(seen: Redirect[], hop: Hop, url: string) {
  const bare = (u: string) => u.split("#")[0];
  const mine = () =>
    seen.filter(
      (r) => (r.method ?? hop.method) === hop.method && bare(r.url) === bare(url) && (r.body ?? hop.body) === hop.body,
    );
  for (const end = Date.now() + 1000; !mine().length && Date.now() < end; ) await sleep(20);
  const answers = mine();
  if (new Set(answers.map((a) => `${a.status} ${a.headers.location ?? ""}`)).size !== 1) {
    const why = answers.length
      ? "the page sent the same request at the same time and their redirects differ, so this one's cannot be told apart"
      : "its answer was not seen, so where it leads is unknown";
    // the origin only: the address is the filled request's, and can hold a session's value
    throw new Error(`not following a redirect from ${new URL(url).origin}: ${why}`);
  }
  const { status, headers } = answers[0]!;
  return { status, headers, body: "", url, location: headers.location };
}

/** One tier-2 fetch's hold on the requests of the page it runs in. */
interface Watch {
  /** may this request be the fetch's own? Same method and origin: the page's own can look alike, which only errs toward "sent" */
  mine(method: string, url: string): boolean;
  /** one of them reached the browser and was let go */
  started: boolean;
  /** given up on before any was let go: each later one is failed in the browser, so none leaves */
  sealed: boolean;
  /** the redirects the page got meanwhile */
  redirects: Redirect[];
}

/** A cached tier-2 page and the fetches watching its requests. */
interface OriginPage {
  /** what it is kept under: its origin, apart for calls that send no cookies */
  key: string;
  origin: string;
  /** the pages of its context, which it is kept in */
  pages: Map<string, OriginPage>;
  page: Page;
  watches: Set<Watch>;
  /** resolves once every redirect the page has got so far is with its watches */
  reported(): Promise<unknown>;
  retired?: boolean;
}

/** A tier-2 fetch none of whose requests left the page, and none of which ever will. */
class NotStarted extends Error {}

/** Hand out a page no more, and close it once no fetch that may still be answered is using it. */
function retire(e: OriginPage): void {
  e.retired = true;
  if (e.pages.get(e.key) === e) e.pages.delete(e.key);
  if ([...e.watches].every((w) => w.sealed)) void within(e.page.close(), undefined);
}

/**
 * A page on `origin` to fetch from: its root, or a blank stand-in when the root redirects elsewhere (api.*
 * to www). `bare`: always the stand-in, since loading the root would send the site the profile's cookies.
 */
async function originPage(ctx: BrowserContext, origin: string, left: () => number, bare: boolean): Promise<OriginPage> {
  const pages = originsIn(ctx);
  const key = bare ? `${origin} bare` : origin;
  const kept = pages.get(key);
  if (kept && !kept.page.isClosed()) {
    if (new URL(kept.page.url()).origin === origin) return kept;
    pages.delete(key);
    await within(kept.page.close(), undefined, Math.min(SEAL_MS, left()));
    if (left() <= 1) throw new Error("the origin page could not be replaced before the call's deadline");
  }
  const page = await openTab(ctx);
  // the same answers as a trigger run's, with no confirm accepted: this page only fetches
  page.on("dialog", (d) => answer(d, d.type() === "beforeunload"));
  if (!bare) await page.goto(origin, { waitUntil: "domcontentloaded", timeout: left() }).catch(() => {});
  let here = "";
  try {
    here = new URL(page.url()).origin;
  } catch {
    /* about:blank */
  }
  if (here !== origin) {
    // Same-origin is what matters for fetch(): serve a blank document at an unused path, never sent to the site.
    const blank = `${origin}/__api_anything_blank__`;
    await page.route(blank, (r) =>
      r.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title></title>" }),
    );
    await page.goto(blank, { waitUntil: "domcontentloaded", timeout: left() });
  }
  // Every request the page sends waits in the browser until it is let go here. So a fetch none of
  // whose requests was let go provably sent nothing, and one given up on can be kept from leaving
  // later, when a stalled page wakes up.
  const cdp = await ctx.newCDPSession(page);
  // a round trip through the page on the same session: the fetch's answer comes on another, and can overtake
  const reported = () => cdp.send("Runtime.evaluate", { expression: "0" });
  const entry: OriginPage = { key, origin, pages, page, watches: new Set(), reported };
  /** what each request under way asked for, by network id; the latest only, since a worker's are never seen to end */
  const asked = new Map<string, Pick<Redirect, "method" | "body">>();
  cdp.on("Fetch.requestPaused", ({ requestId, networkId, request }) => {
    const mine = [...entry.watches].filter((w) => w.mine(request.method, request.url));
    if (networkId) {
      if (asked.size >= 200) asked.delete(asked.keys().next().value!);
      const sent = request.postDataEntries?.map((e) => Buffer.from(e.bytes ?? "", "base64"));
      asked.set(networkId, { method: request.method, body: sent && Buffer.concat(sent).toString() });
    }
    let drop = false;
    for (const w of mine)
      if (w.sealed) drop = true;
      else w.started = true;
    void (
      drop
        ? cdp.send("Fetch.failRequest", { requestId, errorReason: "Aborted" })
        : cdp.send("Fetch.continueRequest", { requestId })
    ).catch(() => {}); // the page is gone
  });
  // Read here and not from Playwright: while anything in the page is routed (another run's guard, the blank
  // page above) it reports no response for a redirect that is not followed.
  cdp.on("Network.requestWillBeSent", ({ requestId, redirectResponse: r }) => {
    if (!r) return;
    const headers = Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k.toLowerCase(), v]));
    for (const w of entry.watches) w.redirects.push({ ...asked.get(requestId), url: r.url, status: r.status, headers });
  });
  for (const over of ["Network.loadingFinished", "Network.loadingFailed"] as const)
    cdp.on(over, ({ requestId }) => void asked.delete(requestId));
  // The page itself answers this one, and a stuck page never does: the fetch then finds that out, and says so.
  // No body is read here, so none is kept for it.
  const enabled = cdp.send("Network.enable", { maxTotalBufferSize: 0, maxResourceBufferSize: 0 });
  await within(enabled, undefined, Math.min(START_MS, left()));
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  // a call that began before this page was up opened one too: only one is kept, and found again to be closed
  const other = pages.get(key);
  pages.set(key, entry);
  if (other) retire(other);
  return entry;
}

// How long a page has to hand its fetch to the browser. It takes milliseconds; a page that has not
// by then is stalled (seen: a cached page whose renderer ran nothing until the next DevTools
// command reached it, so its fetch waited out the whole deadline) and is replaced.
const START_MS = 2000;

export const PAGE_FETCH_TIMEOUT_MS = 30_000;

/** Tier 2: fetch() from inside a page on the site origin, so TLS, cookies and sec-fetch are the browser's own. */
export async function pageFetch(o: {
  origin: string;
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  /** the body's bytes, base64: takes precedence over `body` for a multipart file */
  bodyBase64?: string;
  profileDir: string;
  headless?: boolean;
  timeoutMs?: number;
  /**
   * a read: when the origin page navigates mid-fetch (its own challenge or redirect destroys the
   * context), wait for it to load and fetch once more. A write is never resent: it may have left.
   */
  retryOnNavigation?: boolean;
  /**
   * The request a redirect asks for next, or a throw refusing it. The page takes one hop at a time
   * so that this is asked about each: left to itself, a page's fetch() follows a redirect to
   * another origin with every header and the body. `taken`: the redirects before this one, for
   * the caller's limit. Without it no redirect is followed, and the redirect itself is the answer.
   */
  redirect?: (from: Hop, status: number, location: string, taken: number) => Hop | Promise<Hop>;
  /** "omit": send none of the profile's cookies (someone else's spec, a request that may change something) */
  credentials?: "include" | "omit";
  /** waits for the site's send slot, once Chrome is up: its start overlaps the wait */
  pace?: () => Promise<void>;
  /** attached (API_ANYTHING_CDP) only: the stored cookies the fetch may carry, put into api-anything's context first */
  jar?: StoredCookie[];
  /**
   * the call is of the user's own spec: with API_ANYTHING_CDP_SESSIONS=user the page is a tab of
   * api-anything's in the attached browser's own context, and sends the cookies that browser holds
   */
  own?: boolean;
  /** force the extension bridge (tier-2 bridge-eligible reads); otherwise only active when no CDP endpoint is set */
  bridge?: boolean;
  /**
   * a file read: whether the answer with this status and Content-Type is its file, and the most that may
   * be. The body then crosses from the page as bytes, and any other answer is decoded here as at tier 1.
   */
  file?: (status: number, contentType: string) => number | undefined;
}): Promise<PageFetchResult> {
  return notingLoss(async () => {
    if (o.bridge || (browseMode() && !attached())) {
      if (!o.own)
        throw new AttachError(
          "the OpenCode Browse bridge (API_ANYTHING_BROWSE) runs only the user's own operations: a spec someone else wrote and an operation an agent learned over MCP are refused",
          "unset API_ANYTHING_BROWSE to use api-anything's own browser for it, or set API_ANYTHING_CDP for the DevTools-attached browser",
        );
      if (o.file)
        throw new AttachError(
          "the OpenCode Browse bridge (API_ANYTHING_BROWSE) does not read file responses",
          "unset API_ANYTHING_BROWSE to use api-anything's own browser for this file read, or set API_ANYTHING_CDP for the DevTools-attached browser",
        );
      return fetchViaBrowse(o);
    }
    return fetchInPage(o);
  });
}

async function fetchInPage(o: Parameters<typeof pageFetch>[0]): Promise<PageFetchResult> {
  const timeoutMs = o.timeoutMs ?? PAGE_FETCH_TIMEOUT_MS;
  // One deadline for the whole page fetch: the browser's start, a wait for runs in flight
  // with other cookies (seed), the pace, the origin page's load, every hop of the fetch and a recovery
  // after the page navigated all draw on it.
  const began = Date.now();
  const deadline = began + timeoutMs;
  const left = () => Math.max(1, deadline - Date.now());
  const release = hold();
  let uncarry = () => {};
  try {
    const ctx = await openBrowser(o);
    uncarry = await seed(ctx, o.url, o.jar, Math.max(0, deadline - Date.now()));
    await o.pace?.();
    const once = async (entry: OriginPage, hop: Hop, left: number) => {
      const { page } = entry;
      const origin = new URL(hop.url).origin;
      const w: Watch = {
        mine: (method, url) => method === hop.method && URL.parse(url)?.origin === origin,
        started: false,
        sealed: false,
        redirects: [],
      };
      entry.watches.add(w);
      // An event stream is read here as it arrives, to the bounds of stream.ts, inside what is left of the
      // fetch's time (its abort would throw away what arrived), and then closed.
      const stream = {
        idle: STREAM_IDLE_MS,
        max: Math.max(0, Math.min(STREAM_MAX_MS, left - 500)),
        cap: MAX_BODY_BYTES,
      };
      const run = page.evaluate(
        async ({ url, method, headers, body: bodyText, bodyBase64, left, credentials, stream, whole }) => {
          const body = bodyBase64 ? Uint8Array.from(atob(bodyBase64), (c) => c.charCodeAt(0)) : bodyText;
          const r = await fetch(url, {
            method,
            headers,
            body,
            credentials,
            redirect: "manual",
            signal: AbortSignal.timeout(left),
          });
          if (r.type === "opaqueredirect") return { opaque: true as const, url: r.url };
          const h: Record<string, string> = {};
          r.headers.forEach((v, k) => {
            h[k] = v;
          });
          let cut: "idle" | "time" | "bytes" | undefined;
          const start = Date.now();
          if (whole && !/^\s*text\/event-stream\s*(;|$)/i.test(r.headers.get("content-type") ?? "")) {
            const answer = { opaque: false as const, status: r.status, headers: h, body: "", url: r.url, cut, ms: 0 };
            // no number (a header sent twice reads "100, 100") declares nothing: the bytes are counted as they come
            const declared = Number(r.headers.get("content-length")) || 0;
            const from = r.body?.getReader();
            const pieces: Uint8Array<ArrayBuffer>[] = [];
            let size = 0;
            while (from && declared <= stream.cap && size <= stream.cap) {
              const got = await from.read();
              if (got.done) break;
              size += got.value.byteLength;
              pieces.push(got.value as Uint8Array<ArrayBuffer>);
            }
            if (declared > stream.cap || size > stream.cap) {
              void from?.cancel().catch(() => {});
              return { ...answer, over: Math.max(size, declared) };
            }
            const base64 = await new Promise<string>((done, failed) => {
              const reader = new FileReader();
              reader.onload = () => done((reader.result as string).replace(/^[^,]*,?/, ""));
              reader.onerror = () => failed(reader.error);
              reader.readAsDataURL(new Blob(pieces));
            });
            return { ...answer, base64 };
          }
          if (!r.body || !/^\s*text\/event-stream\s*(;|$)/i.test(r.headers.get("content-type") ?? ""))
            return {
              opaque: false as const,
              status: r.status,
              headers: h,
              body: await r.text(),
              url: r.url,
              cut,
              ms: 0,
            };
          const reader = r.body.getReader();
          const decoder = new TextDecoder();
          let text = "";
          let bytes = 0;
          let last = start;
          let pending: Promise<ReadableStreamReadResult<Uint8Array>> | undefined;
          for (;;) {
            const idleAt = last + stream.idle;
            const end = start + stream.max;
            const wait = Math.min(idleAt, end) - Date.now();
            if (wait <= 0) {
              cut = idleAt < end ? "idle" : "time";
              break;
            }
            pending ??= reader.read();
            let timer: ReturnType<typeof setTimeout> | undefined;
            const got = await Promise.race([
              pending,
              new Promise<undefined>((done) => {
                timer = setTimeout(() => done(undefined), wait);
              }),
            ]);
            clearTimeout(timer);
            if (!got) continue;
            pending = undefined;
            if (got.done) break;
            bytes += got.value.byteLength;
            if (bytes > stream.cap) {
              cut = "bytes";
              break;
            }
            const piece = decoder.decode(got.value, { stream: true });
            text += piece;
            // a piece with a field line is an event on its way; comments alone are a heartbeat
            if (/(?:^|[\r\n])[^:\r\n]/.test(piece)) last = Date.now();
          }
          if (cut) void reader.cancel().catch(() => {});
          return {
            opaque: false as const,
            status: r.status,
            headers: h,
            body: text,
            url: r.url,
            cut,
            ms: Date.now() - start,
          };
        },
        {
          ...hop,
          bodyBase64: o.bodyBase64,
          left,
          credentials: o.credentials ?? ("include" as const),
          stream,
          whole: !!o.file,
        },
      );
      // the page itself can hang (a stuck renderer): the budget holds either way
      let timer: NodeJS.Timeout | undefined;
      let quietTimer: NodeJS.Timeout | undefined;
      // the timer and Chrome's own unwind cost a little more than the bound: say both
      const ran = () => `${Date.now() - began} ms elapsed since tier 2 page fetch started`;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no response within ${timeoutMs} ms (${ran()})`)), left + 1000);
      });
      // cut short by the deadline, the window says nothing about the page: the call ran out of time
      const why = () =>
        left < START_MS
          ? `no response within ${timeoutMs} ms: the page never sent the request`
          : `the page did not send the request within ${START_MS} ms`;
      const quiet = new Promise<never>((_, reject) => {
        quietTimer = setTimeout(() => void (!w.started && reject(new NotStarted(why()))), Math.min(START_MS, left));
      });
      try {
        const r = await Promise.race([run, late, quiet]);
        if (r.opaque) {
          if (o.bodyBase64 !== undefined)
            throw new Error(
              "the upload was answered with a redirect, which a file body does not follow; the write may have run",
            );
          await within(entry.reported(), undefined, Math.min(1000, Math.max(1, deadline - Date.now())));
          return await redirectOf(w.redirects, hop, r.url);
        }
        const { cut, ms, ...sent } = r;
        const { base64, over, ...answer } = { base64: undefined, over: undefined, ...sent };
        if (over !== undefined) throw bodyOver(over);
        if (base64 !== undefined) {
          const bytes = Buffer.from(base64, "base64");
          const type = answer.headers["content-type"] ?? "";
          const cap = o.file!(answer.status, type);
          if (cap !== undefined && bytes.byteLength > cap) throw bodyOver(bytes.byteLength, cap);
          return {
            ...answer,
            ...(cap === undefined ? { body: decodeBody(bytes, type) } : { bytes }),
            location: undefined,
          };
        }
        return { ...answer, ...(cut ? { truncated: streamCut(cut, ms) } : {}), location: undefined };
      } catch (e) {
        const message = (e as Error).message;
        const timedOut = /TimeoutError|timed out|signal timed out|no response within/i.test(message);
        if (!w.started) {
          // decided before anything was let go, so whatever the page sends from now on is failed
          w.sealed = true;
          if (e instanceof NotStarted) throw e;
          if (timedOut) throw new NotStarted(why());
          if (page.isClosed() || /Execution context was destroyed|navigat/i.test(message))
            throw new NotStarted(`the page went away before it sent the request: ${message.split("\n")[0]}`);
        }
        if (timedOut) throw new Error(`no response within ${timeoutMs} ms (${ran()})`);
        throw e;
      } finally {
        clearTimeout(timer);
        clearTimeout(quietTimer);
        if (!w.sealed) entry.watches.delete(w);
        if (entry.retired) retire(entry);
      }
    };
    let entry = await originPage(ctx, o.origin, left, o.credentials === "omit");
    let replaced = false;
    let navigated = false;
    /** `first`: no hop before this one was sent, so a hop that never left means the call sent nothing */
    const fetchHop = async (hop: Hop, first: boolean) => {
      for (;;) {
        try {
          return await once(entry, hop, left());
        } catch (e) {
          if (e instanceof NotStarted) {
            // nothing left, so even a write may go again: once, from a fresh page, inside the same deadline
            retire(entry);
            if (replaced || left() <= 1) throw first ? new PageUnreachable(e.message) : new Error(e.message);
            replaced = true;
            entry = await originPage(ctx, o.origin, left, o.credentials === "omit");
            continue;
          }
          if (
            navigated ||
            !o.retryOnNavigation ||
            !/Execution context was destroyed|navigat/i.test((e as Error).message)
          )
            throw e;
          navigated = true;
          const { page } = entry;
          // waitForFunction outlives a context swap (a bare load-state wait can resolve on the old document)
          await page
            .waitForFunction(() => document.readyState !== "loading", undefined, { timeout: left() })
            .catch(() => {});
          // it may have landed on another origin (a challenge's redirect): start from a fresh page on ours
          let here = "";
          try {
            here = new URL(page.url()).origin;
          } catch {
            /* about:blank */
          }
          if (here !== o.origin) {
            retire(entry);
            await within(page.close(), undefined, Math.min(SEAL_MS, left()));
            entry = await originPage(ctx, o.origin, left, o.credentials === "omit");
          }
          // the fetch may have reached the site before the page went: sending it again is another request
          await o.pace?.();
        }
      }
    };
    // Pseudo-headers are invalid names for fetch(); forbidden ones (cookie, host, ...) the browser drops itself.
    const headers = Object.fromEntries(Object.entries(o.headers).filter(([k]) => !k.startsWith(":")));
    const body = o.method === "GET" || o.method === "HEAD" ? undefined : o.body;
    let hop: Hop = { url: o.url, method: o.method, headers, body };
    const t0 = performance.now();
    let redirected = false;
    // Redirects are taken by hand, as at tier 1; how many is the policy's to say.
    try {
      for (let hops = 0; ; hops++) {
        const { location, ...r } = await fetchHop(hop, hops === 0);
        redirected ||= !!location;
        if (!location || !o.redirect) return { ...r, ms: Math.round(performance.now() - t0), redirected };
        hop = await o.redirect(hop, r.status, location, hops);
      }
    } catch (e) {
      // a page a call failed on (a dead server, a stale document, a stall) is not handed to the next one
      retire(entry);
      throw e;
    }
  } finally {
    uncarry();
    release();
  }
}

/** A confirm or prompt the sign-in window answered for the person in front of it. */
export interface WindowDialog {
  type: "confirm" | "prompt";
  /** the page's own text: for a person's eyes, never an agent's */
  message: string;
  /** origin of the page or frame that showed it, or "null" when it is not known */
  origin: string;
  /** the site being signed in to showed it: `acceptConfirms` accepts its confirm */
  ownSite: boolean;
  accepted: boolean;
  /** declined with `acceptConfirms` too: the site asked too often in a row */
  tooOften?: true;
}

/**
 * Open `url` headed so the user can sign in. Resolves when they close the window or press Enter
 * in the terminal; what counts as logged in is the caller's call. Returns the site's cookies as the
 * window opened, before the page loaded; once it had loaded (`loaded`, `markLoaded`; the last read
 * before the window ended, when it ended first); and as it closed. Attached (API_ANYTHING_CDP), the window
 * is a tab of api-anything's own context in that browser, started with `jar`, and its cookies are
 * that context's alone; the browser going away while it is open throws AttachError. `signal` ends the
 * window as Enter does, then closes it (the MCP server's cap): its own pages, nothing else.
 */
export async function login(o: {
  url: string;
  profileDir: string;
  waitForEnter?: boolean;
  /** attached only: the stored cookies the window starts with, as api-anything's own profile would hold them */
  jar?: StoredCookie[];
  signal?: AbortSignal;
  /** accept a confirm() that `url`'s own site shows; another site's page or frame is declined all the same */
  acceptConfirms?: boolean;
  /** told of each confirm and prompt the window answered, as it does */
  onDialog?: (d: WindowDialog) => void;
}): Promise<{ opened: StoredCookie[]; loaded: StoredCookie[]; closed: StoredCookie[] }> {
  const release = hold();
  try {
    return await notingLoss(() => loginWindow(o));
  } finally {
    release();
  }
}

/** How long a dialog waits to be told which frame showed it; the page waits on the dialog anyway. */
const FRAME_MS = 2000;

/**
 * With `acceptConfirms`, no more than `ASKS` confirms in `ASKS_MS` are accepted: a page that asks "Try again?"
 * of each failure would load itself over and over, faster than any person answers.
 */
const ASKS = 5;
const ASKS_MS = 10_000;

/**
 * The address of the frame that shows a page's dialog, from the page's DevTools session: Playwright
 * names only the page, and a frame of another site in it can ask too. Undefined when it is not told in
 * time, as for a dialog a popup showed before its session was there.
 */
async function dialogFrames(ctx: BrowserContext, page: Page): Promise<(d: Dialog) => Promise<string | undefined>> {
  const cdp = await ctx.newCDPSession(page);
  // a page shows one dialog at a time
  let open: { url: string; type: string; message: string } | undefined;
  let told = () => {};
  cdp.on("Page.javascriptDialogOpening", (e) => {
    open = e;
    told();
  });
  cdp.on("Page.javascriptDialogClosed", () => {
    open = undefined;
  });
  await cdp.send("Page.enable");
  return async (d) => {
    if (!open) await within(new Promise<void>((r) => (told = r)), undefined, FRAME_MS);
    return open?.type === d.type() && open.message === d.message() ? open.url : undefined;
  };
}

// It does not close itself once a login cookie appears: a site can set its session cookie before a
// second factor, a consent page or a redirect back from the identity provider is done, and closing
// then would keep a half-finished sign-in.
async function loginWindow({
  url,
  profileDir,
  waitForEnter = true,
  jar,
  signal,
  acceptConfirms,
  onDialog: report,
}: Parameters<typeof login>[0]): ReturnType<typeof login> {
  const ctx = await openBrowser({ profileDir, headless: false });
  const own = guests.has(ctx);
  const uncarry = await seed(ctx, url, jar, LOCK_WAIT_MS);
  let opened: StoredCookie[];
  let page: Page;
  try {
    opened = siteCookies(await ctx.cookies(), url);
    // attached: a tab of its own, never a page a call is using, shown in front where the browser lets it;
    // api-anything's own: the blank window it opened with, unless a sign-in window (its tab or a popup)
    // or a call shows it
    const free = (p: Page) =>
      !windowPages.has(p) && p.url() === "about:blank" && ![...originsIn(ctx).values()].some((o) => o.page === p);
    page = own ? await ctx.newPage() : (ctx.pages().find(free) ?? (await ctx.newPage()));
    windowPages.add(page);
  } catch (e) {
    uncarry();
    throw e;
  }
  if (own) await within(page.bringToFront(), undefined);
  // Playwright answers the window's dialogs, not the human: leaving or closing a page is never refused
  // (a dismissed beforeunload would keep it open), an alert is only read, a prompt declined. So is a
  // confirm, unless the user asked for the site's own to be accepted (`acceptConfirms`): an identity
  // provider's page, or any other site's, is not the one they answered for, nor is its frame in the
  // site's page. A confirm whose frame is not known is declined, unless the page has no other.
  const site = siteOf(new URL(url).hostname);
  const frames = new Map<Page, ReturnType<typeof dialogFrames>>();
  /** when the last confirms were accepted, `ASKS` of them at most */
  const accepts: number[] = [];
  const onDialog = async (d: Dialog) => {
    const type = d.type();
    if (type !== "confirm" && type !== "prompt") return answer(d, true);
    const from = d.page();
    const frame = from && frames.get(from);
    const told =
      frame &&
      (await within(
        frame.then((f) => f(d)),
        undefined,
        FRAME_MS + 500,
      ));
    // not told, as for a popup that asks as it opens: a page with no frame in it asked itself
    const at = URL.parse(told ?? (from?.frames().length === 1 ? from.url() : ""));
    const ownSite = !!at && /^https?:$/.test(at.protocol) && siteOf(at.hostname) === site;
    const may = type === "confirm" && ownSite && !!acceptConfirms;
    const tooOften = may && accepts.length === ASKS && Date.now() - accepts[0]! < ASKS_MS;
    const accepted = may && !tooOften;
    if (accepted && accepts.push(Date.now()) > ASKS) accepts.shift();
    answer(d, accepted);
    report?.({
      type,
      message: d.message(),
      origin: at?.origin ?? "null",
      ownSite,
      accepted,
      ...(tooOften ? { tooOften } : {}),
    });
  };
  // the window's pages: its tab and the popups it opened (an identity provider's sign-in), never the
  // pages of a call or of another window in the same context
  const mine = new Set<Page>();
  const onPage = (p: Page) => {
    mine.add(p);
    windowPages.add(p);
    const f = dialogFrames(ctx, p);
    f.catch(() => {}); // a page that closed at once: it shows nothing
    frames.set(p, f);
    p.on("dialog", onDialog);
    p.on("popup", onPage);
  };
  onPage(page);
  // The cookies are read while the window is open, never after it closed: closing Chrome's last window
  // on Linux or Windows quits it, and a quitting Chrome's jar has lost its session cookies (a login
  // cookie among them, on many sites). So the jar is read on every response, where a Set-Cookie lands,
  // and every half second for one a script sets. A read counts only if it completed while the window
  // was open (one in flight when it closed may answer from the quitting jar), and of those the newest
  // started is kept.
  let snapshot: Cookie[] = [];
  let started = 0;
  let kept = 0;
  /** the read that started first once the page had loaded (`markLoaded`): what the load itself set */
  let loadRead = Number.POSITIVE_INFINITY;
  let loaded: Cookie[] | undefined;
  /** no more reads start */
  let shut = false;
  /** the window began closing: no read that completes from here counts */
  let closing = false;
  const reads = new Set<Promise<void>>();
  const read = () => {
    if (shut) return;
    const n = ++started;
    const r = ctx.cookies().then(
      (c) => {
        if (closing) return;
        if (n > kept) [kept, snapshot] = [n, c];
        if (n === loadRead) loaded = c;
      },
      () => {},
    );
    reads.add(r);
    void r.finally(() => reads.delete(r));
  };
  ctx.on("response", read);
  const poll = setInterval(read, 500);
  // Loaded is the page's DOMContentLoaded (its document's Set-Cookie is in the jar by then), or the end of
  // the navigation for a page that fired none: not its load event, which a slow subresource can hold
  // while the user already answers the page. A window that ended first did nothing after a load.
  const markLoaded = () => {
    if (loadRead !== Number.POSITIVE_INFINITY || shut) return;
    loadRead = started + 1;
    read();
  };
  page.once("domcontentloaded", markLoaded);
  let onEnter = () => {};
  let close = () => {};
  let entered = false;
  /** the context itself closed (api-anything's own browser quit), not just the window's tab */
  let ctxGone = false;
  const ctxClose = () => {
    ctxGone = true;
    close();
  };
  // a persistent context (api-anything's own profile) has no Browser object
  const browserAtOpen = ctx.browser();
  const done = new Promise<void>((resolve) => {
    onEnter = () => {
      entered = true;
      resolve();
    };
    close = () => {
      closing = true;
      shut = true;
      resolve();
    };
    ctx.once("close", ctxClose);
    page.once("close", close);
    browserAtOpen?.once("disconnected", close);
    if (page.isClosed()) close(); // closed while it was being set up
    // The MCP server's stdin is its transport; only the CLI reads Enter.
    if (waitForEnter) {
      process.stdin.once("data", onEnter);
      process.stdin.resume();
    }
    if (signal?.aborted) onEnter();
    else signal?.addEventListener("abort", onEnter, { once: true });
  });
  try {
    // a dialog of the page's first script is told apart too; a window closed meanwhile ends the wait
    await Promise.race([within(Promise.resolve(frames.get(page)), undefined, FRAME_MS), done]);
    // A user who clicks away before the page has loaded interrupts this navigation; the window stays theirs.
    // Enter (or a close) ends the wait even while a slow subresource holds the page's load event.
    await Promise.race([page.goto(url).catch(() => {}), done]);
    markLoaded();
    read();
    await done;
    // A closed tab leaves a context that outlives it holding what the user did last there: that is read
    // now, so a choice made a moment before closing is not lost to the poll's interval. Attached, the
    // context is api-anything's own in a browser the user runs; in api-anything's own browser, only while
    // another page keeps it open (another window's tab, a call's page): closing the last window quits
    // Chrome, whose jar has lost its session cookies by then. A browser that went away (quit, killed)
    // takes the context along, and those reads with it.
    const browser = ctx.browser();
    const outlives = own ? !!browser && !leaving.has(browser) : !ctxGone && ctx.pages().length > 0;
    if (outlives) {
      shut = true;
      await Promise.all(reads);
      const last = await within<Cookie[] | undefined>(ctx.cookies(), undefined, 2000);
      if (!last && own)
        throw new AttachError(
          "the attached browser (API_ANYTHING_CDP) went away while the sign-in window was open: nothing was kept, and the stored session is unchanged",
          "start the browser again with its DevTools port, then open the window again",
        );
      if (last) snapshot = last;
    }
    // Enter leaves the window open, so one more read is current (unless the user closes it meanwhile).
    if (entered && !shut) read();
    shut = true;
    await Promise.all(reads);
  } finally {
    clearInterval(poll);
    ctx.off("response", read);
    ctx.off("close", ctxClose);
    page.off("domcontentloaded", markLoaded);
    browserAtOpen?.off("disconnected", close);
    signal?.removeEventListener("abort", onEnter);
    if (waitForEnter) {
      process.stdin.off("data", onEnter);
      process.stdin.pause();
    }
    uncarry();
    // Ending the window ends its pages only: another window's tab and a call's page in the same context
    // go on, and the context closes when idle, as after any call. api-anything's own browser that
    // nothing else holds is closed now, as it always was: the profile is let go at once.
    await Promise.allSettled([...mine].map((p) => within(p.close(), undefined)));
    if (!own && users === 1) await closeBrowser();
  }
  return { opened, loaded: siteCookies(loaded ?? snapshot, url), closed: siteCookies(snapshot, url) };
}
