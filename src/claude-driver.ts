/**
 * Interactive driver for the Claude in Chrome extension (`fcoeoabgfenejglbffodgkkbkcdhcgfn`) over
 * the loopback host RPC (`claudeRpc`). It exposes the extension's tool surface directly (tabs,
 * navigation, accessibility tree, page text, JavaScript, screenshots, mouse/keyboard actions,
 * form filling, console/network reads and batches) with state-based waiting and no fixed sleeps.
 *
 * Page readiness is state-based: `waitFor`/`waitForSelector` check immediately and return as soon as
 * the expression/element is ready (25 ms polling floor). `timeoutMs` values are safety caps.
 * Mouse actions use the extension's `computer` tool, which draws its own cursor while acting and
 * hides it when the tool call finishes.
 */
import { randomUUID } from "node:crypto";
import { claudeRpc } from "./claude-host.js";

export type ClaudeDriverRpc = (tool: string, args: Record<string, unknown>, timeoutMs: number) => Promise<unknown>;

export interface ClaudeDriverOptions {
  rpc?: ClaudeDriverRpc;
  /** Safety cap for extension calls and waits. Default 30 s. */
  timeoutMs?: number;
}

export interface ClaudeWaitOptions {
  timeoutMs?: number;
}

export interface ClaudeElementRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ClaudeContentBlock {
  type?: string;
  text?: string;
  source?: { type?: string; media_type?: string; mediaType?: string; data?: string };
  [key: string]: unknown;
}

export interface ClaudeImage {
  mediaType: string;
  data: string;
}

export interface ClaudeToolResult {
  content: ClaudeContentBlock[];
  /** First text block (the tool's main output). */
  text: string;
  /** Every text block joined, including extension tab-context text. */
  allText: string;
  images: ClaudeImage[];
  raw: unknown;
}

export interface ClaudeTab {
  tabId: number;
  title: string;
  url: string;
}

export interface ClaudeTabContext {
  availableTabs: ClaudeTab[];
  selectedTabId?: number;
  tabGroupId?: number;
  text: string;
}

export interface ClaudeScreenshot {
  data: string;
  mediaType: string;
  text: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function isUndefinedMarker(v: unknown): boolean {
  return isRecord(v) && Object.keys(v).length === 1 && v.__apiAnythingUndefined === true;
}

function decodeValue(v: unknown): unknown {
  if (isUndefinedMarker(v)) return undefined;
  if (Array.isArray(v)) return v.map(decodeValue);
  if (isRecord(v)) {
    const out: Record<string, unknown> = {};
    for (const [k, value] of Object.entries(v)) out[k] = decodeValue(value);
    return out;
  }
  return v;
}

/** Normalize the extension's `{content:[...]}` tool result. */
export function parseClaudeToolResult(raw: unknown): ClaudeToolResult {
  const content =
    isRecord(raw) && Array.isArray(raw.content) ? (raw.content.filter(isRecord) as ClaudeContentBlock[]) : [];
  const texts = content.filter((b) => b.type === "text" && typeof b.text === "string").map((b) => b.text as string);
  const images: ClaudeImage[] = [];
  for (const b of content) {
    if (b.type !== "image" || !isRecord(b.source) || typeof b.source.data !== "string") continue;
    images.push({
      mediaType: b.source.media_type ?? b.source.mediaType ?? "image/jpeg",
      data: b.source.data,
    });
  }
  return { content, text: texts[0] ?? "", allText: texts.join("\n"), images, raw };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const isBlankTabUrl = (url: string): boolean =>
  url === "" || url === "about:blank" || url.startsWith("chrome://newtab") || url.startsWith("chrome://new-tab-page");

export class ClaudeDriver {
  readonly timeoutMs: number;
  private readonly rpc: ClaudeDriverRpc;
  private tab: number | undefined;
  private freshBlank = false;

  constructor(opts: ClaudeDriverOptions = {}) {
    this.rpc = opts.rpc ?? ((tool, args, timeoutMs) => claudeRpc(tool, args, timeoutMs));
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  get tabId(): number | undefined {
    return this.tab;
  }

  private requireTab(): number {
    if (this.tab === undefined) throw new Error("the Claude driver has no tab yet: call open() or useTab() first");
    return this.tab;
  }

  /** A fresh tab sits on chrome://new-tab-page, where log tools trigger Claude's permission popup. */
  private requireLogTab(tool: string): number {
    const tabId = this.requireTab();
    if (this.freshBlank)
      throw new Error(
        `cannot call ${tool} on a blank new tab: navigate to an http(s) page first (chrome://new-tab-page triggers Claude's permission popup)`,
      );
    return tabId;
  }

  /** Raw extension tool call: returns the unmodified `tool_response` result. */
  async request<T = unknown>(tool: string, args: Record<string, unknown> = {}, timeoutMs = this.timeoutMs): Promise<T> {
    return (await this.rpc(tool, args, Math.max(1, timeoutMs))) as T;
  }

  /** Call an extension tool and normalize its `content` blocks. */
  async call(tool: string, args: Record<string, unknown> = {}, timeoutMs = this.timeoutMs): Promise<ClaudeToolResult> {
    return parseClaudeToolResult(await this.request(tool, args, timeoutMs));
  }

  /** Current MCP tab group context. `createIfEmpty` creates a group with a blank tab if needed. */
  async tabs(opts: { createIfEmpty?: boolean } = {}): Promise<ClaudeTabContext> {
    const res = await this.call("tabs_context_mcp", opts.createIfEmpty ? { createIfEmpty: true } : {});
    let parsed: Record<string, unknown> = {};
    try {
      const value = JSON.parse(res.text) as unknown;
      if (isRecord(value)) parsed = value;
    } catch {
      // Plain-text context: keep empty tab list.
    }
    const availableTabs = Array.isArray(parsed.availableTabs)
      ? parsed.availableTabs.filter(isRecord).flatMap((t): ClaudeTab[] => {
          if (typeof t.tabId !== "number") return [];
          const url = typeof t.url === "string" ? t.url : "";
          const title = typeof t.title === "string" ? t.title : "";
          return [{ tabId: t.tabId, title, url }];
        })
      : [];
    return {
      availableTabs,
      selectedTabId: typeof parsed.selectedTabId === "number" ? parsed.selectedTabId : undefined,
      tabGroupId: typeof parsed.tabGroupId === "number" ? parsed.tabGroupId : undefined,
      text: res.text,
    };
  }

  /**
   * Open a tab in the extension's MCP tab group, optionally navigate it, and select it. When no
   * group exists yet, reuse the blank tab that `tabs_context_mcp(createIfEmpty)` creates so a
   * close empties and removes the group instead of leaving a stray chrome://newtab tab behind.
   */
  async open(url?: string, opts: { force?: boolean } = {}): Promise<number> {
    const existing = await this.tabs();
    let tabId: number;
    if (existing.tabGroupId === undefined) {
      const created = await this.tabs({ createIfEmpty: true });
      const blank = created.availableTabs.find((t) => isBlankTabUrl(t.url));
      tabId = blank ? blank.tabId : await this.createTab(created);
    } else {
      tabId = await this.createTab(existing);
    }
    this.tab = tabId;
    this.freshBlank = true;
    if (url !== undefined) await this.navigate(url, opts);
    return tabId;
  }

  private async createTab(before: ClaudeTabContext): Promise<number> {
    const beforeIds = new Set(before.availableTabs.map((t) => t.tabId));
    const created = await this.call("tabs_create_mcp", {});
    let id = /Tab ID:\s*(\d+)/.exec(created.text)?.[1];
    if (!id) {
      const after = await this.tabs();
      const fresh = after.availableTabs.find((t) => !beforeIds.has(t.tabId));
      if (fresh) id = String(fresh.tabId);
    }
    if (!id) throw new Error(`the Claude extension did not return a new tab id: ${created.text.slice(0, 200)}`);
    const tabId = Number(id);
    if (!Number.isInteger(tabId)) throw new Error(`the Claude extension returned an invalid tab id: ${id}`);
    return tabId;
  }

  async useTab(tabId: number): Promise<void> {
    const ctx = await this.tabs();
    const found = ctx.availableTabs.find((t) => t.tabId === tabId);
    if (!found) throw new Error(`tab ${tabId} is not in the Claude extension's MCP tab group`);
    this.tab = tabId;
    // Non-http(s) tabs (blank, chrome://) reject marker JS and can trigger Claude's permission popup.
    this.freshBlank = !/^https?:\/\//i.test(found.url);
  }

  /** Close a tab in the MCP group (the active tab by default). */
  async close(tabId = this.requireTab()): Promise<string> {
    const res = await this.call("tabs_close_mcp", { tabId });
    if (tabId === this.tab) {
      this.tab = undefined;
      this.freshBlank = false;
    }
    return res.text;
  }

  /** Evaluate a synchronous expression in the page and return its value. */
  async evaluate<T = unknown>(expression: string, timeoutMs = this.timeoutMs): Promise<T> {
    const tabId = this.requireTab();
    const wrapped =
      `(() => { try { return JSON.stringify({ ok: true, value: (${expression}) }, (_, v) => ` +
      `v === undefined ? { __apiAnythingUndefined: true } : v); } catch (e) { ` +
      `return JSON.stringify({ ok: false, error: String((e && e.stack) || e) }); } })()`;
    const res = await this.call("javascript_tool", { action: "javascript_exec", text: wrapped, tabId }, timeoutMs);
    let parsed: unknown;
    try {
      parsed = JSON.parse(res.text);
    } catch {
      throw new Error(`the Claude extension returned a non-JSON evaluation result: ${res.text.slice(0, 200)}`);
    }
    if (!isRecord(parsed)) throw new Error("the Claude extension returned an invalid evaluation result");
    if (parsed.ok !== true) throw new Error(String(parsed.error ?? "page evaluation failed"));
    return decodeValue(parsed.value) as T;
  }

  /**
   * Wait until `expression` is truthy, checking immediately and returning the first truthy value.
   * `timeoutMs` is only a safety cap; no fixed wait runs before the first check.
   */
  async waitFor<T = unknown>(expression: string, opts: ClaudeWaitOptions = {}): Promise<T> {
    const timeoutMs = opts.timeoutMs ?? this.timeoutMs;
    const deadline = Date.now() + Math.max(1, timeoutMs);
    const wrapped = `(() => { try { return (${expression}); } catch { return null; } })()`;
    let lastError: unknown;
    for (;;) {
      try {
        const value = await this.evaluate<T>(wrapped, timeoutMs);
        if (value) return value;
      } catch (e) {
        lastError = e;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        const detail = lastError instanceof Error ? ` (last error: ${lastError.message})` : "";
        throw new Error(`timed out after ${timeoutMs} ms waiting for: ${expression.slice(0, 120)}${detail}`);
      }
      await sleep(Math.min(10, remaining));
    }
  }

  /** Wait until `selector` matches a visible element with a non-zero box; returns its rect. */
  async waitForSelector(selector: string, opts: ClaudeWaitOptions = {}): Promise<ClaudeElementRect> {
    const sel = JSON.stringify(selector);
    return this.waitFor<ClaudeElementRect>(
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
  }

  /**
   * Navigate and wait until the new document is complete. A marker in the old document
   * distinguishes a same-URL reload from the old document, while a hash-only navigation resolves
   * against the current document instead of waiting for a reload that never happens.
   */
  async navigate(url: string, opts: ClaudeWaitOptions & { force?: boolean } = {}): Promise<void> {
    const tabId = this.requireTab();
    const timeoutMs = opts.timeoutMs ?? this.timeoutMs;
    const key = `__apiAnythingNav_${randomUUID().replace(/-/g, "")}`;
    const token = randomUUID();
    const lower = url.toLowerCase();
    const history = lower === "back" || lower === "forward";
    const target = history ? null : url;
    const hashFn = "(function(s){let h=0;for(let i=0;i<s.length;i++)h=(Math.imul(h,31)+s.charCodeAt(i))|0;return h;})";
    // Return only booleans and a hash: the extension redacts tool output that contains a query string.
    const probe =
      this.freshBlank && target
        ? undefined
        : await this.evaluate<unknown>(
            `(() => {
  let marked = false;
  try { window[${JSON.stringify(key)}] = ${JSON.stringify(token)}; marked = window[${JSON.stringify(key)}] === ${JSON.stringify(token)}; } catch {}
  let hashOnly = false;
  const target = ${JSON.stringify(target)};
  if (target) {
    try {
      const from = new URL(location.href);
      const to = new URL(target);
      hashOnly = from.origin === to.origin && from.pathname === to.pathname && from.search === to.search && from.hash !== to.hash;
    } catch {}
  }
  return { marked, hashOnly, hrefHash: ${hashFn}(location.href) };
})()`,
            Math.min(timeoutMs, 5000),
          ).catch(() => undefined);
    const info =
      typeof probe === "object" && probe !== null
        ? (probe as { marked?: unknown; hashOnly?: unknown; hrefHash?: unknown })
        : undefined;
    const markerSet = info?.marked === true;
    const hashOnly = info?.hashOnly === true;
    const beforeHash = typeof info?.hrefHash === "number" ? info.hrefHash : undefined;
    const hash = hashOnly && target ? JSON.stringify(new URL(target).hash) : "";
    await this.call("navigate", { url, tabId, ...(opts.force ? { force: true } : {}) }, Math.min(timeoutMs, 30_000));
    this.freshBlank = false;
    const condition = hashOnly
      ? `location.hash === ${hash}`
      : markerSet
        ? `window[${JSON.stringify(key)}] !== ${JSON.stringify(token)}`
        : target
          ? `${`h === ${JSON.stringify(target)}`}${beforeHash !== undefined ? ` || ${hashFn}(h) !== ${beforeHash}` : ""}`
          : beforeHash !== undefined
            ? `${hashFn}(h) !== ${beforeHash}`
            : "true";
    await this.waitFor(
      `(() => {
  const h = location.href;
  if (document.readyState !== "complete" || h === "about:blank") return false;
  return ${condition};
})()`,
      { timeoutMs },
    );
  }

  /** Take a screenshot via the extension's computer tool. */
  async screenshotResult(): Promise<ClaudeScreenshot> {
    const tabId = this.requireTab();
    const res = await this.call("computer", { action: "screenshot", tabId });
    const image = res.images[0];
    if (!image) throw new Error(`the Claude extension returned no screenshot data: ${res.text.slice(0, 200)}`);
    return { data: image.data, mediaType: image.mediaType, text: res.text };
  }

  /** Take a screenshot; returns base64 image data. */
  async screenshot(): Promise<string> {
    return (await this.screenshotResult()).data;
  }

  /** Move the extension's visible cursor to (x, y) without clicking. */
  async moveMouse(x: number, y: number): Promise<string> {
    const tabId = this.requireTab();
    return (await this.call("computer", { action: "hover", coordinate: [x, y], tabId })).text;
  }

  /** Click at (x, y) with a real mouse event. */
  async click(x: number, y: number, opts: { button?: "left" | "right"; clickCount?: 1 | 2 | 3 } = {}): Promise<string> {
    const tabId = this.requireTab();
    const count = opts.clickCount ?? 1;
    if (opts.button === "right" && count !== 1) throw new Error("right_click does not support clickCount");
    const action =
      opts.button === "right"
        ? "right_click"
        : count === 3
          ? "triple_click"
          : count === 2
            ? "double_click"
            : "left_click";
    return (await this.call("computer", { action, coordinate: [x, y], tabId })).text;
  }

  async clickSelector(selector: string, opts: ClaudeWaitOptions = {}): Promise<ClaudeElementRect> {
    const sel = JSON.stringify(selector);
    const rect = await this.waitFor<ClaudeElementRect>(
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
  }

  /** Click an element reference returned by `readPage` or `find`. */
  async clickRef(ref: string): Promise<string> {
    const tabId = this.requireTab();
    return (await this.call("computer", { action: "left_click", ref, tabId })).text;
  }

  /** Scroll an element reference into view. */
  async scrollTo(ref: string): Promise<string> {
    const tabId = this.requireTab();
    return (await this.call("computer", { action: "scroll_to", ref, tabId })).text;
  }

  /** Type text through the extension's keyboard action (line breaks press Enter). */
  async typeText(text: string): Promise<string> {
    const tabId = this.requireTab();
    return (await this.call("computer", { action: "type", text, tabId })).text;
  }

  /** Press key(s) such as `"Enter"`, `"ctrl+a"`, `"Backspace Backspace"`. */
  async press(keys: string): Promise<string> {
    const tabId = this.requireTab();
    return (await this.call("computer", { action: "key", text: keys, tabId })).text;
  }

  /** Wait for an input/editable element, click it, confirm focus, then type into it. */
  async typeInto(selector: string, text: string, opts: ClaudeWaitOptions & { clear?: boolean } = {}): Promise<void> {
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
  }

  /** Scroll at (x, y). A number is vertical wheel distance in pixels (`< 0` scrolls up). */
  async scroll(
    x: number,
    y: number,
    amount: number | { direction: "up" | "down" | "left" | "right"; amount?: number },
  ): Promise<string> {
    const tabId = this.requireTab();
    const opts =
      typeof amount === "number"
        ? {
            direction: amount < 0 ? ("up" as const) : ("down" as const),
            amount: Math.min(10, Math.max(1, Math.ceil(Math.abs(amount) / 100) || 1)),
          }
        : { direction: amount.direction, amount: Math.min(10, Math.max(1, amount.amount ?? 3)) };
    return (
      await this.call("computer", {
        action: "scroll",
        coordinate: [x, y],
        scroll_direction: opts.direction,
        scroll_amount: opts.amount,
        tabId,
      })
    ).text;
  }

  /** Drag from `start` to `end` with the left mouse button held. */
  async drag(start: [number, number], end: [number, number]): Promise<string> {
    const tabId = this.requireTab();
    return (
      await this.call("computer", {
        action: "left_click_drag",
        start_coordinate: start,
        coordinate: end,
        tabId,
      })
    ).text;
  }

  /** Zoom into a page region `[x0, y0, x1, y1]`, returning the screenshot. */
  async zoom(region: [number, number, number, number]): Promise<ClaudeScreenshot> {
    const tabId = this.requireTab();
    const res = await this.call("computer", { action: "zoom", region, tabId });
    const image = res.images[0];
    if (!image) throw new Error(`the Claude extension returned no zoom screenshot: ${res.text.slice(0, 200)}`);
    return { data: image.data, mediaType: image.mediaType, text: res.text };
  }

  /** Set a form element by its accessibility reference (`ref_...`). */
  async fill(ref: string, value: string | number | boolean): Promise<string> {
    const tabId = this.requireTab();
    return (await this.call("form_input", { ref, value, tabId })).text;
  }

  /** Accessibility tree of the page (or an element subtree). */
  async readPage(
    opts: { filter?: "interactive" | "all"; depth?: number; refId?: string; maxChars?: number } = {},
  ): Promise<ClaudeToolResult> {
    const tabId = this.requireTab();
    return this.call("read_page", {
      tabId,
      ...(opts.filter ? { filter: opts.filter } : {}),
      ...(opts.depth !== undefined ? { depth: opts.depth } : {}),
      ...(opts.refId ? { ref_id: opts.refId } : {}),
      ...(opts.maxChars !== undefined ? { max_chars: opts.maxChars } : {}),
    });
  }

  /** Natural-language element search; returns refs usable with `clickRef`/`fill`/`scrollTo`. */
  async find(query: string): Promise<ClaudeToolResult> {
    const tabId = this.requireTab();
    return this.call("find", { query, tabId });
  }

  /** Raw rendered page text, prioritizing article content. */
  async pageText(maxChars?: number): Promise<string> {
    const tabId = this.requireTab();
    const res = await this.call("get_page_text", {
      tabId,
      ...(maxChars !== undefined ? { max_chars: maxChars } : {}),
    });
    return res.text;
  }

  /** Console messages recorded for the active tab. */
  async readConsole(
    opts: { pattern?: string; onlyErrors?: boolean; clear?: boolean; limit?: number } = {},
  ): Promise<ClaudeToolResult> {
    const tabId = this.requireLogTab("read_console_messages");
    return this.call("read_console_messages", {
      tabId,
      pattern: opts.pattern ?? ".*",
      ...(opts.onlyErrors !== undefined ? { onlyErrors: opts.onlyErrors } : {}),
      ...(opts.clear !== undefined ? { clear: opts.clear } : {}),
      ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
    });
  }

  /** Network requests recorded for the active tab. */
  async readNetwork(opts: { urlPattern?: string; clear?: boolean; limit?: number } = {}): Promise<ClaudeToolResult> {
    const tabId = this.requireLogTab("read_network_requests");
    return this.call("read_network_requests", {
      tabId,
      ...(opts.urlPattern ? { urlPattern: opts.urlPattern } : {}),
      ...(opts.clear !== undefined ? { clear: opts.clear } : {}),
      ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
    });
  }

  /** Resize the browser window containing the active tab. */
  async resize(width: number, height: number): Promise<string> {
    const tabId = this.requireTab();
    return (await this.call("resize_window", { width, height, tabId })).text;
  }

  /** Run several extension tools sequentially in one `browser_batch` call. */
  async batch(actions: { name: string; input: Record<string, unknown> }[]): Promise<ClaudeToolResult> {
    return this.call("browser_batch", { actions });
  }
}
