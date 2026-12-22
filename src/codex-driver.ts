/**
 * Interactive driver for the ChatGPT Chrome extension (`com.openai.codexextension`) over the
 * loopback host RPC (`codexRpc`). Unlike `fetchViaCodex` (a guarded tier-2 page fetch), this exposes
 * the extension's browser session directly: raw RPC, generic CDP passthrough, state-based waiting
 * and real mouse/keyboard input with the extension's visible cursor overlay.
 *
 * Cursor UX: the overlay appears on the first `moveMouse` (never on tab creation), every operation
 * resets the idle timer, and 500 ms after the last operation the driver hides it by finalizing the
 * turn (`finalizeTabs` + `turnEnded`; the extension has no standalone hide RPC). The tab closes by
 * default; pass `onIdle: "handoff" | "deliverable"` to keep it, and `open()` reuses a tab the
 * session already holds (including a kept handoff tab) instead of creating duplicates. `hide()`
 * can be called explicitly.
 *
 * Page readiness is state-based, not a fixed sleep: `waitFor`/`waitForSelector` check the page
 * immediately and return as soon as the expression is truthy (a 5 ms in-page polling floor is
 * only the retry spacing, never a pre-check delay). `timeoutMs` values are safety caps, not waits.
 * `navigate` waits for the new document to reach DOM-ready (`interactive` by default, or
 * `complete` when requested) instead of assuming a download time, using a per-navigation document
 * marker so same-URL reloads cannot resolve against the old document.
 */
import { randomUUID } from "node:crypto";
import { codexRpc } from "./codex-host.js";

export type CodexDriverRpc = (method: string, params: Record<string, unknown>, timeoutMs: number) => Promise<unknown>;

export type CodexTabStatus = "close" | "handoff" | "deliverable";

export interface CodexDriverOptions {
  rpc?: CodexDriverRpc;
  /** Defaults to the stable `"aa-api-anything"` so a kept handoff tab is reused across instances. */
  sessionId?: string;
  turnId?: string;
  /** Idle time after the last operation before the cursor hides and the turn ends. Default 500 ms. */
  idleHideMs?: number;
  /** What happens to the tab when the idle timer hides the cursor. Default `"close"`. */
  onIdle?: CodexTabStatus;
  /** Safety cap for RPC/CDP calls and waits. Default 30 s. */
  timeoutMs?: number;
}

export interface CodexOpenOptions {
  focus?: boolean;
  /** Reuse a tab already held by this session, including a kept handoff tab. Default true. */
  reuse?: boolean;
}

export interface CodexWaitOptions {
  timeoutMs?: number;
}

export interface CodexNavigateOptions extends CodexWaitOptions {
  /** DOM-ready (`interactive`, default) is the fastest reliable trigger; `complete` waits for subresources. */
  waitUntil?: "interactive" | "complete";
}

export interface CodexElementRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface KeySpec {
  key: string;
  code: string;
  vk: number;
  text?: string;
}

const SPECIAL_KEYS: Record<string, KeySpec> = {
  Enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
  Tab: { key: "Tab", code: "Tab", vk: 9 },
  Escape: { key: "Escape", code: "Escape", vk: 27 },
  Backspace: { key: "Backspace", code: "Backspace", vk: 8 },
  Delete: { key: "Delete", code: "Delete", vk: 46 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  Home: { key: "Home", code: "Home", vk: 36 },
  End: { key: "End", code: "End", vk: 35 },
  PageUp: { key: "PageUp", code: "PageUp", vk: 33 },
  PageDown: { key: "PageDown", code: "PageDown", vk: 34 },
  Space: { key: " ", code: "Space", vk: 32, text: " " },
};

function charKey(ch: string): KeySpec | undefined {
  if (/^[a-zA-Z]$/.test(ch)) {
    const upper = ch.toUpperCase();
    return { key: ch, code: `Key${upper}`, vk: upper.charCodeAt(0), text: ch };
  }
  if (/^[0-9]$/.test(ch)) return { key: ch, code: `Digit${ch}`, vk: ch.charCodeAt(0), text: ch };
  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class CodexDriver {
  readonly sessionId: string;
  readonly turnId: string;
  readonly idleHideMs: number;
  private readonly rpc: CodexDriverRpc;
  private readonly onIdle: CodexTabStatus;
  private readonly timeoutMs: number;
  private tab: number | undefined;
  private attached = false;
  private freshTab = false;
  private busy = 0;
  private shown = false;
  private hidden = false;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private hidePromise: Promise<void> | undefined;
  private resolveIdle!: () => void;
  private readonly idleDone = new Promise<void>((resolve) => (this.resolveIdle = resolve));

  constructor(opts: CodexDriverOptions = {}) {
    this.sessionId = opts.sessionId ?? "aa-api-anything";
    this.turnId = opts.turnId ?? `turn-${randomUUID()}`;
    this.rpc = opts.rpc ?? ((method, params, timeoutMs) => codexRpc(method, params, timeoutMs));
    this.idleHideMs = Math.max(0, opts.idleHideMs ?? 500);
    this.onIdle = opts.onIdle ?? "close";
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  /** `{ session_id, turn_id }` for raw RPC methods that need the active session. */
  get context(): { session_id: string; turn_id: string } {
    return { session_id: this.sessionId, turn_id: this.turnId };
  }

  get tabId(): number | undefined {
    return this.tab;
  }

  get isCursorShown(): boolean {
    return this.shown;
  }

  get isHidden(): boolean {
    return this.hidden;
  }

  /** Resolves when the cursor session has ended (idle timer or explicit `hide()`). */
  whenIdle(): Promise<void> {
    return this.idleDone;
  }

  private clearIdle(): void {
    if (this.idleTimer !== undefined) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  private armIdle(): void {
    if (this.hidden || this.busy > 0 || !this.shown) return;
    this.clearIdle();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (this.busy === 0) void this.hide();
    }, this.idleHideMs);
  }

  /**
   * Run one public operation. No static waits are added; while an operation is in flight the
   * cursor cannot hide, and its completion restarts the idle countdown.
   */
  private async activity<T>(fn: () => Promise<T>): Promise<T> {
    if (this.hidden) throw new Error("the codex driver session is already hidden");
    this.busy += 1;
    this.clearIdle();
    try {
      return await fn();
    } finally {
      this.busy -= 1;
      if (this.busy === 0) this.armIdle();
    }
  }

  /** Raw extension RPC access to every method the installed extension accepts. */
  async request<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = this.timeoutMs,
  ): Promise<T> {
    return this.activity(async () => (await this.rpc(method, params, Math.max(1, timeoutMs))) as T);
  }

  /**
   * Focus and optionally navigate this session's tab, reusing a tab it already holds (including
   * a kept handoff tab) unless `reuse: false`; create one when none exists.
   */
  async open(url?: string, opts: CodexOpenOptions = {}): Promise<number> {
    return this.activity(async () => {
      await this.rpc("getInfo", {}, Math.min(5000, this.timeoutMs));
      let tabId: number | undefined;
      if (opts.reuse !== false) {
        const held = await this.rpc("getTabs", this.context, Math.min(8000, this.timeoutMs)).catch(() => []);
        if (Array.isArray(held)) {
          for (const item of held) {
            const id = (item as { id?: unknown } | null)?.id;
            if (typeof id === "number" && Number.isInteger(id)) {
              tabId = id;
              break;
            }
          }
        }
      }
      if (tabId !== undefined) {
        this.tab = tabId;
        this.attached = false;
        this.freshTab = false;
      } else {
        const created = (await this.rpc(
          "createTab",
          { session_id: this.sessionId, turn_id: this.turnId },
          Math.min(10_000, this.timeoutMs),
        )) as { id?: unknown } | undefined;
        if (!created || typeof created.id !== "number" || !Number.isInteger(created.id))
          throw new Error("the ChatGPT extension did not return an integer tab id from createTab");
        this.tab = created.id;
        this.attached = false;
        this.freshTab = true;
      }
      if (opts.focus !== false)
        await this.rpc(
          "focusTab",
          { session_id: this.sessionId, turn_id: this.turnId, tabId: this.tab },
          Math.min(8000, this.timeoutMs),
        );
      if (url !== undefined) await this.navigate(url);
      return this.tab;
    });
  }

  /** Focus the session tab so the extension's overlay cursor is visible while active. */
  async focus(): Promise<boolean> {
    return this.activity(async () => {
      const tabId = this.requireTab();
      return (
        (await this.rpc(
          "focusTab",
          { session_id: this.sessionId, turn_id: this.turnId, tabId },
          Math.min(8000, this.timeoutMs),
        )) === true
      );
    });
  }

  private requireTab(): number {
    if (this.tab === undefined) throw new Error("the codex driver has no tab yet: call open() first");
    return this.tab;
  }

  /** Attach the debugger to the session tab (required before `cdp`). Idempotent. */
  async attach(timeoutMs = this.timeoutMs): Promise<void> {
    await this.activity(async () => {
      const tabId = this.requireTab();
      await this.rpc(
        "attach",
        { session_id: this.sessionId, turn_id: this.turnId, tabId, networkPolicy: { constraints: [] } },
        Math.max(1, timeoutMs),
      );
      this.attached = true;
    });
  }

  /** Generic CDP passthrough. Re-attaches once when navigation detached the debugger. */
  async cdp(
    method: string,
    commandParams: Record<string, unknown> = {},
    timeoutMs = this.timeoutMs,
  ): Promise<Record<string, unknown> | undefined> {
    return this.activity(async () => {
      const tabId = this.requireTab();
      if (!this.attached) await this.attach(timeoutMs);
      const call = () =>
        this.rpc(
          "executeCdp",
          { session_id: this.sessionId, turn_id: this.turnId, target: { tabId }, method, commandParams },
          Math.max(1, timeoutMs),
        );
      let res: unknown;
      try {
        res = await call();
      } catch (e) {
        if (!/attach|debugger|target/i.test(String((e as Error)?.message ?? e))) throw e;
        this.attached = false;
        await this.attach(timeoutMs);
        res = await call();
      }
      return res as Record<string, unknown> | undefined;
    });
  }

  /** Evaluate an expression in the page, returning its value (default awaits promises). */
  async evaluate<T = unknown>(expression: string, awaitPromise = true, timeoutMs = this.timeoutMs): Promise<T> {
    const res = await this.cdp("Runtime.evaluate", { expression, awaitPromise, returnByValue: true }, timeoutMs);
    if (res?.exceptionDetails) {
      const details = res.exceptionDetails as {
        exception?: { description?: string };
        text?: string;
      };
      throw new Error(details.exception?.description || details.text || "page evaluation failed");
    }
    const result = res?.result as { value?: T } | undefined;
    return result?.value as T;
  }

  /**
   * Wait until `expression` is truthy, checking immediately and returning the first truthy value.
   * A visible tab polls in-page inside one awaited `Runtime.evaluate` call and resolves as soon as
   * the condition becomes truthy; a hidden tab (whose timers may be throttled) returns at once
   * and the driver retries. `timeoutMs` is only a safety cap; no fixed wait runs before the first check.
   */
  async waitFor<T = unknown>(expression: string, opts: CodexWaitOptions = {}): Promise<T> {
    return this.activity(async () => {
      const timeoutMs = opts.timeoutMs ?? this.timeoutMs;
      const deadline = Date.now() + Math.max(1, timeoutMs);
      const wrapped = `(() => { try { return (${expression}); } catch { return null; } })()`;
      let lastError: unknown;
      const timeout = () => {
        const detail = lastError instanceof Error ? ` (last error: ${lastError.message})` : "";
        return new Error(`timed out after ${timeoutMs} ms waiting for: ${expression.slice(0, 120)}${detail}`);
      };
      for (;;) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw timeout();
        const script = `(async () => {
  const check = () => ${wrapped};
  const end = performance.now() + ${Math.max(1, Math.ceil(remaining))};
  let last = "";
  for (;;) {
    try {
      const value = await check();
      if (value) return { ok: true, value };
    } catch (e) {
      last = String((e && e.message) || e);
    }
    const left = end - performance.now();
    if (left <= 0) return { ok: false, last };
    if (document.visibilityState === "hidden") return { hidden: true, last };
    await new Promise((resolve) => setTimeout(resolve, Math.min(25, left)));
  }
})()`;
        let res: { ok?: boolean; value?: T; hidden?: boolean; last?: string } | undefined;
        try {
          res = await this.evaluate<{ ok?: boolean; value?: T; hidden?: boolean; last?: string }>(
            script,
            true,
            Math.max(250, Math.ceil(remaining) + 1000),
          );
        } catch (e) {
          lastError = e;
          const left = deadline - Date.now();
          if (left <= 0) throw timeout();
          await sleep(Math.min(10, left));
          continue;
        }
        if (res?.ok) return res.value as T;
        if (res?.last) lastError = new Error(res.last);
        if (res && res.ok === false) throw timeout();
        const left = deadline - Date.now();
        if (left <= 0) throw timeout();
        await sleep(Math.min(10, left));
      }
    });
  }

  /** Wait until `selector` matches an element with a non-zero box; returns its center point. */
  async waitForSelector(selector: string, opts: CodexWaitOptions = {}): Promise<CodexElementRect> {
    return this.activity(async () => {
      const sel = JSON.stringify(selector);
      return this.waitFor<CodexElementRect>(
        `(() => {
  for (const el of document.querySelectorAll(${sel})) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    if (getComputedStyle(el).visibility === "hidden") continue;
    if (typeof el.checkVisibility === "function" && !el.checkVisibility()) continue;
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), width: r.width, height: r.height };
  }
  return null;
})()`,
        opts,
      );
    });
  }

  /**
   * Navigate and wait for the new document to reach the requested readiness state. A marker in
   * the old document distinguishes a same-URL reload from the old document, and a hash-only
   * navigation resolves against the current document instead of waiting for a reload that never
   * happens.
   */
  async navigate(url: string, opts: CodexNavigateOptions = {}): Promise<void> {
    await this.activity(async () => {
      const timeoutMs = opts.timeoutMs ?? this.timeoutMs;
      const waitUntil = opts.waitUntil ?? "interactive";
      const ready =
        waitUntil === "complete" ? `document.readyState === "complete"` : `document.readyState !== "loading"`;
      const fresh = this.freshTab;
      this.freshTab = false;
      const key = `__apiAnythingNav_${randomUUID().replace(/-/g, "")}`;
      const token = randomUUID();
      const probe = fresh
        ? undefined
        : await this.evaluate<unknown>(
            `(() => {
  let marked = false;
  try { window[${JSON.stringify(key)}] = ${JSON.stringify(token)}; marked = window[${JSON.stringify(key)}] === ${JSON.stringify(token)}; } catch {}
  return { href: location.href, marked };
})()`,
            true,
            Math.min(5000, timeoutMs),
          ).catch(() => undefined);
      const before = typeof probe === "string" ? probe : String((probe as { href?: unknown } | undefined)?.href ?? "");
      const markerSet = typeof probe === "object" && probe !== null && (probe as { marked?: unknown }).marked === true;
      const hashOnly = (() => {
        if (!before) return false;
        try {
          const from = new URL(before);
          const to = new URL(url);
          return (
            from.origin === to.origin &&
            from.pathname === to.pathname &&
            from.search === to.search &&
            from.hash !== to.hash
          );
        } catch {
          return false;
        }
      })();
      await this.cdp("Page.navigate", { url }, Math.min(10_000, timeoutMs));
      const u = JSON.stringify(url);
      const b = JSON.stringify(before);
      const marker = markerSet ? `window[${JSON.stringify(key)}] !== ${JSON.stringify(token)}` : "";
      const condition = hashOnly
        ? `${ready} && h === ${u}`
        : marker
          ? `${ready} && h !== "about:blank" && ${marker}`
          : fresh
            ? `${ready} && h !== "about:blank" && !h.startsWith("chrome://newtab") && !h.startsWith("chrome://new-tab-page")`
            : `${ready} && h !== "about:blank" && (h === ${u} || h !== ${b})`;
      await this.waitFor(
        `(() => {
  const h = location.href;
  return ${condition};
})()`,
        { timeoutMs },
      );
    });
  }

  /** Screenshot via `Page.captureScreenshot`; returns base64 data. */
  async screenshot(format: "png" | "jpeg" | "webp" = "png"): Promise<string> {
    return this.activity(async () => {
      const res = await this.cdp("Page.captureScreenshot", { format });
      const data = res?.data;
      if (typeof data !== "string") throw new Error("the ChatGPT extension returned no screenshot data");
      return data;
    });
  }

  /**
   * Move the extension's visible cursor to (x, y) and dispatch a real `mouseMoved` event.
   * This is the first call that shows the cursor; it waits for the spring animation's arrival ack.
   */
  async moveMouse(x: number, y: number): Promise<void> {
    await this.activity(async () => {
      const tabId = this.requireTab();
      await this.rpc(
        "moveMouse",
        { session_id: this.sessionId, turn_id: this.turnId, tabId, x, y },
        Math.min(8000, this.timeoutMs),
      );
      this.shown = true;
      await this.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0 });
    });
  }

  /** Move the cursor, press and release the mouse at (x, y). */
  async click(
    x: number,
    y: number,
    opts: { button?: "left" | "right" | "middle"; clickCount?: number } = {},
  ): Promise<void> {
    await this.activity(async () => {
      const button = opts.button ?? "left";
      const clickCount = opts.clickCount ?? 1;
      await this.moveMouse(x, y);
      const buttons = button === "left" ? 1 : button === "right" ? 2 : 4;
      await this.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, buttons, clickCount });
      await this.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, buttons: 0, clickCount });
    });
  }

  /** Scroll the element into view and click its center once it is visible. */
  async clickSelector(selector: string, opts: CodexWaitOptions = {}): Promise<CodexElementRect> {
    return this.activity(async () => {
      const sel = JSON.stringify(selector);
      const rect = await this.waitFor<CodexElementRect>(
        `(() => {
  for (const el of document.querySelectorAll(${sel})) {
    const r0 = el.getBoundingClientRect();
    if (r0.width <= 0 || r0.height <= 0) continue;
    if (getComputedStyle(el).visibility === "hidden") continue;
    if (typeof el.checkVisibility === "function" && !el.checkVisibility()) continue;
    el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), width: r.width, height: r.height };
  }
  return null;
})()`,
        opts,
      );
      await this.click(rect.x, rect.y);
      return rect;
    });
  }

  /** Real key press through CDP: `keyDown` with text (or `rawKeyDown`) + `keyUp`. */
  async press(key: string, opts: { code?: string; vk?: number; text?: string } = {}): Promise<void> {
    await this.activity(async () => {
      const spec: KeySpec = SPECIAL_KEYS[key] ??
        (key.length === 1 ? charKey(key) : undefined) ?? {
          key,
          code: key,
          vk: key.length === 1 ? key.charCodeAt(0) : 0,
        };
      const code = opts.code ?? spec.code;
      const vk = opts.vk ?? spec.vk;
      const text = opts.text ?? spec.text;
      await this.cdp(
        "Input.dispatchKeyEvent",
        text !== undefined
          ? {
              type: "keyDown",
              key: spec.key,
              code,
              text,
              unmodifiedText: text,
              windowsVirtualKeyCode: vk,
              nativeVirtualKeyCode: vk,
            }
          : {
              type: "rawKeyDown",
              key: spec.key,
              code,
              windowsVirtualKeyCode: vk,
              nativeVirtualKeyCode: vk,
            },
      );
      await this.cdp("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: spec.key,
        code,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk,
      });
    });
  }

  /** Type text with real key events (printable ASCII); other characters use `Input.insertText`. */
  async typeText(text: string): Promise<void> {
    await this.activity(async () => {
      for (const ch of text) {
        if (charKey(ch)) await this.press(ch);
        else await this.cdp("Input.insertText", { text: ch });
      }
    });
  }

  /** Wait for an input/editable element, click it, confirm focus, then type into it. */
  async typeInto(selector: string, text: string, opts: CodexWaitOptions & { clear?: boolean } = {}): Promise<void> {
    await this.activity(async () => {
      await this.clickSelector(selector, opts);
      const sel = JSON.stringify(selector);
      await this.waitFor(
        `(() => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    if (getComputedStyle(el).visibility === "hidden") return false;
    if (typeof el.checkVisibility === "function" && !el.checkVisibility()) return false;
    return true;
  };
  const active = document.activeElement;
  const el = [...document.querySelectorAll(${sel})].find((c) => isVisible(c) && (c === active || c.contains(active)));
  if (!el) return false;
  if (${opts.clear !== false}) {
    if (typeof el.select === "function") el.select();
    else if (el.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  }
  return true;
})()`,
        opts,
      );
      await this.typeText(text);
    });
  }

  /**
   * Move the cursor to (x, y) and scroll with a real wheel event (`yDistance < 0` scrolls up).
   * The compositor applies wheel events asynchronously; wait for `scrollY` with `waitFor` if needed.
   */
  async scroll(x: number, y: number, yDistance: number): Promise<void> {
    await this.activity(async () => {
      await this.moveMouse(x, y);
      await this.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: yDistance });
    });
  }

  /**
   * End the cursor turn now. The extension has no standalone hide RPC, so this finalizes the tab
   * and calls `turnEnded`; the visible cursor disappears and the tab is closed or handed off.
   */
  hide(opts: { keep?: CodexTabStatus } = {}): Promise<void> {
    if (this.hidePromise) return this.hidePromise;
    this.hidden = true;
    this.clearIdle();
    const status = opts.keep ?? this.onIdle;
    this.hidePromise = (async () => {
      try {
        if (this.tab !== undefined) {
          const keep = status === "close" ? [] : [{ tabId: this.tab, status }];
          await this.rpc(
            "finalizeTabs",
            { session_id: this.sessionId, turn_id: this.turnId, keep },
            Math.min(8000, this.timeoutMs),
          ).catch(() => undefined);
          await this.rpc(
            "turnEnded",
            { session_id: this.sessionId, turn_id: this.turnId },
            Math.min(5000, this.timeoutMs),
          ).catch(() => undefined);
        }
      } finally {
        this.resolveIdle();
      }
    })();
    return this.hidePromise;
  }
}
