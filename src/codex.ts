/**
 * Tier-2 page fetches through the ChatGPT Chrome extension (`com.openai.codexextension`). The
 * extension drives a fresh tab via `chrome.debugger`; api-anything talks to it through the local
 * native-messaging host (`codex-host.ts`) over loopback JSON-RPC. One tab and session per fetch,
 * closed afterwards; request and response bodies are transferred in chunks under Chrome's native
 * messaging size limit.
 */
import { randomUUID } from "node:crypto";
import type { BrowseFetchOptions } from "./browse.js";
import type { PageFetchResult } from "./browser.js";
import { CODEX_SETUP_NEXT, codexRpc } from "./codex-host.js";
import { MAX_BODY_BYTES } from "./http.js";
import type { Request as Hop } from "./spec.js";
import { STREAM_IDLE_MS, STREAM_MAX_MS, streamCut } from "./stream.js";

export type CodexFetchOptions = BrowseFetchOptions;

export type CodexRpc = (method: string, params: Record<string, unknown>, timeoutMs: number) => Promise<unknown>;

const DEFAULT_TIMEOUT_MS = 30_000;
/** Base64 characters sent per evaluate call, under Chrome's 1 MB host-to-extension message limit. */
const BODY_CHUNK = 262_144;
/** Body characters read back per evaluate call, under the native messaging response limit. */
const READ_CHUNK = 131_072;
const KEY = "__apiAnythingCodex";
const REQ = JSON.stringify(`${KEY}Req`);
const RES = JSON.stringify(`${KEY}Res`);

const defaultRpc: CodexRpc = (method, params, timeoutMs) => codexRpc(method, params, timeoutMs);

const firstLine = (e: unknown) =>
  String((e as Error)?.message ?? e)
    .split("\n")[0]!
    .trim();

function timeoutError(timeoutMs: number, began: number): Error {
  return new Error(
    `no response within ${timeoutMs} ms (${Date.now() - began} ms elapsed since tier 2 ChatGPT extension fetch started)`,
  );
}

export interface CodexHopOptions {
  key: string;
  url: string;
  method: string;
  headers: Record<string, string>;
  credentials: "include" | "omit";
  left: number;
  stream: { idle: number; max: number; cap: number };
}

/** The page-side fetch for one hop; stores the response body on `window` for chunked retrieval. */
export function codexHopScript(o: CodexHopOptions): string {
  return `(async () => {
const OPTS = ${JSON.stringify(o)};
const START = Date.now();
try {
  const req = window[OPTS.key + "Req"];
  let body;
  if (req && req.b64) {
    const bin = atob(req.b64);
    body = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) body[i] = bin.charCodeAt(i);
  }
  let r;
  try {
    r = await fetch(OPTS.url, {
      method: OPTS.method,
      headers: OPTS.headers,
      body,
      credentials: OPTS.credentials,
      redirect: "manual",
      signal: AbortSignal.timeout(OPTS.left),
    });
  } catch (e) {
    return { ok: false, phase: "fetch", error: String(e && e.message || e) };
  }
  if (r.type === "opaqueredirect") return { ok: true, opaque: true, url: r.url };
  const h = {};
  r.headers.forEach((v, k) => { h[k] = v; });
  let cut;
  let text;
  const start = Date.now();
  const ct = r.headers.get("content-type") ?? "";
  if (!r.body || !/^\\s*text\\/event-stream\\s*(;|$)/i.test(ct)) {
    text = await r.text();
  } else {
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    text = "";
    let bytes = 0;
    let last = start;
    let pending;
    for (;;) {
      const idleAt = last + OPTS.stream.idle;
      const end = start + OPTS.stream.max;
      const wait = Math.min(idleAt, end) - Date.now();
      if (wait <= 0) {
        cut = idleAt < end ? "idle" : "time";
        break;
      }
      pending ??= reader.read();
      let timer;
      const got = await Promise.race([
        pending,
        new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), wait); }),
      ]);
      clearTimeout(timer);
      if (!got) continue;
      pending = undefined;
      if (got.done) break;
      bytes += got.value.byteLength;
      if (bytes > OPTS.stream.cap) {
        cut = "bytes";
        break;
      }
      const piece = decoder.decode(got.value, { stream: true });
      text += piece;
      if (/(?:^|[\\r\\n])[^:\\r\\n]/.test(piece)) last = Date.now();
    }
    if (cut) void reader.cancel().catch(() => {});
  }
  window[OPTS.key + "Res"] = { body: text };
  return { ok: true, opaque: false, status: r.status, headers: h, url: r.url, cut, ms: Date.now() - start };
} catch (e) {
  return { ok: false, phase: "script", error: String(e && e.message || e) };
}
})()`;
}

interface CdpEvalResult {
  result?: { type?: string; value?: unknown; description?: string; subtype?: string };
  exceptionDetails?: { text?: string; exception?: { description?: string } };
}

function remoteValue(res: unknown): unknown {
  const r = (res ?? {}) as CdpEvalResult;
  if (r.exceptionDetails) {
    const detail = r.exceptionDetails.exception?.description || r.exceptionDetails.text || "page script threw";
    throw new Error(`ChatGPT extension page evaluation failed: ${firstLine(detail)}`);
  }
  const ro = r.result && typeof r.result === "object" && "type" in r.result ? r.result : (r as { value?: unknown });
  return ro?.value;
}

function betweenEvents(events: unknown): { method: string; params: Record<string, unknown> }[] {
  const ws = events as { events?: unknown } | undefined;
  return Array.isArray(ws?.events)
    ? (ws.events as { method?: unknown; params?: unknown }[]).map((e) => ({
        method: String(e.method ?? ""),
        params: (e.params && typeof e.params === "object" ? e.params : {}) as Record<string, unknown>,
      }))
    : [];
}

function headerValue(headers: unknown, name: string): string | undefined {
  if (Array.isArray(headers)) {
    const hit = headers.find(
      (h) => h && typeof h === "object" && String((h as { name?: unknown }).name ?? "").toLowerCase() === name,
    ) as { value?: unknown } | undefined;
    return hit?.value === undefined ? undefined : String(hit.value);
  }
  if (headers && typeof headers === "object") {
    const hit = Object.entries(headers as Record<string, unknown>).find(([k]) => k.toLowerCase() === name);
    return hit?.[1] === undefined ? undefined : String(hit[1]);
  }
  return undefined;
}

/** Redirect responses seen in the extension's CDP Network events for one manual-mode fetch. */
function redirectsFromEvents(
  events: { method: string; params: Record<string, unknown> }[],
  current: Hop,
): { status: number; location: string; headers: Record<string, string> }[] {
  const requests = new Map<string, { method?: string; url?: string }>();
  const answers: { method?: string; url?: string; status?: number; headers?: unknown }[] = [];
  const bare = (u: string) => String(u).split("#")[0];
  for (const ev of events) {
    const p = ev.params;
    if (ev.method === "Network.requestWillBeSent") {
      const id = String(p.requestId ?? "");
      const req = (p.request ?? {}) as { method?: string; url?: string };
      const prev = id ? requests.get(id) : undefined;
      const rr = p.redirectResponse as { status?: number; headers?: unknown; url?: string } | undefined;
      if (rr && typeof rr.status === "number") {
        answers.push({
          method: prev?.method ?? req.method,
          url: prev?.url ?? rr.url ?? req.url,
          status: rr.status,
          headers: rr.headers,
        });
      }
      if (id) requests.set(id, { method: req.method, url: req.url });
    } else if (ev.method === "Network.responseReceived") {
      const id = String(p.requestId ?? "");
      const resp = (p.response ?? {}) as { status?: number; headers?: unknown; url?: string };
      const req = requests.get(id);
      answers.push({ method: req?.method, url: resp.url ?? req?.url, status: resp.status, headers: resp.headers });
    }
  }
  const redirects: { status: number; location: string; headers: Record<string, string> }[] = [];
  for (const a of answers) {
    if (a.method && a.method !== current.method) continue;
    if (!a.url || bare(a.url) !== bare(current.url)) continue;
    const status = a.status;
    if (typeof status !== "number" || !(status >= 300 && status < 400)) continue;
    const location = headerValue(a.headers, "location");
    if (!location) continue;
    const headers: Record<string, string> = {};
    if (Array.isArray(a.headers)) {
      for (const h of a.headers) {
        if (h && typeof h === "object" && "name" in h && "value" in h)
          headers[String((h as { name: unknown }).name).toLowerCase()] = String((h as { value: unknown }).value);
      }
    } else if (a.headers && typeof a.headers === "object") {
      for (const [k, v] of Object.entries(a.headers as Record<string, unknown>)) headers[k.toLowerCase()] = String(v);
    }
    if (!redirects.some((r) => r.status === status && r.location === location))
      redirects.push({ status, location, headers });
  }
  return redirects;
}

/**
 * A tier-2 fetch through the ChatGPT extension's debugger API. Each hop uses the page's own
 * `fetch(..., { redirect: "manual" })` on a fresh tab at the request's origin; redirects are read
 * from the extension's Network events and followed one hop at a time by the caller's policy.
 */
export async function fetchViaCodex(o: CodexFetchOptions, rpc: CodexRpc = defaultRpc): Promise<PageFetchResult> {
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const began = Date.now();
  const deadline = began + timeoutMs;
  const left = () => Math.max(1, deadline - Date.now());
  const cap = (ms: number) => Math.max(500, Math.min(120_000, ms));
  const sid = `aa-${randomUUID()}`;
  const tid = `turn-${randomUUID()}`;
  let tab: string | number | undefined;
  const callRpc: CodexRpc = async (method, params, ms) => {
    try {
      return await rpc(method, params, ms);
    } catch (e) {
      const message = String((e as Error)?.message ?? e);
      if (/answered 504|did not answer .* within \d+ ms/i.test(message)) throw timeoutError(timeoutMs, began);
      throw e;
    }
  };

  try {
    await callRpc("getInfo", {}, cap(Math.min(5000, left())));
    await o.pace?.();
    const created = (await callRpc("createTab", { session_id: sid, turn_id: tid }, cap(Math.min(5000, left())))) as {
      id?: string | number;
    };
    if (!created || (typeof created.id !== "number" && typeof created.id !== "string"))
      throw new Error("the ChatGPT extension did not return a tab id from createTab");
    tab = created.id;

    let attached = false;
    const attach = async (timeoutMsLeft: number) => {
      await callRpc(
        "attach",
        { session_id: sid, turn_id: tid, tabId: tab, networkPolicy: { constraints: [] } },
        cap(timeoutMsLeft),
      );
      attached = true;
    };
    const cdp = async (method: string, commandParams: Record<string, unknown>, timeoutMsLeft: number) => {
      if (!attached) await attach(timeoutMsLeft);
      const call = () =>
        callRpc(
          "executeCdp",
          { session_id: sid, turn_id: tid, target: { tabId: tab }, method, commandParams },
          cap(timeoutMsLeft),
        );
      let res: unknown;
      try {
        res = await call();
      } catch (e) {
        if (!/attach|debugger|target/i.test(String((e as Error).message))) throw e;
        attached = false;
        await attach(timeoutMsLeft);
        res = await call();
      }
      if (method === "Page.navigate") attached = false;
      return res;
    };
    const evaluate = async (expression: string, timeoutMsLeft: number, awaitPromise = false) =>
      remoteValue(await cdp("Runtime.evaluate", { expression, awaitPromise, returnByValue: true }, timeoutMsLeft));

    // The origin page hosts the page-side fetch, so its cookies and origin are the user's.
    await cdp("Page.navigate", { url: o.origin }, Math.min(10_000, left()));
    {
      const originDeadline = Date.now() + Math.min(10_000, left());
      let href = "";
      let ready = "";
      for (;;) {
        const wait = Math.min(originDeadline, deadline) - Date.now();
        if (wait <= 0) break;
        const state = (await evaluate("({ href: location.href, ready: document.readyState })", wait)) as
          | { href?: unknown; ready?: unknown }
          | undefined;
        href = String(state?.href ?? "");
        ready = String(state?.ready ?? "");
        let origin = "";
        try {
          origin = new URL(href).origin;
        } catch {
          // about:blank or an invalid URL
        }
        if (origin === o.origin && ready && ready !== "loading") break;
        if (ready === "complete" && origin !== o.origin && href && !/^about:blank/i.test(href)) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      let origin = "";
      try {
        origin = new URL(href).origin;
      } catch {
        // about:blank or an invalid URL
      }
      if (origin !== o.origin)
        throw new Error(
          `the origin page landed on ${href || "(unknown)"} instead of ${o.origin}; the ChatGPT extension bridge cannot serve a blank page at that origin`,
        );
    }

    const headers = Object.fromEntries(Object.entries(o.headers).filter(([k]) => !k.startsWith(":")));
    let hop: Hop = {
      url: o.url,
      method: o.method,
      headers,
      body: o.method === "GET" || o.method === "HEAD" ? undefined : o.body,
    };
    const t0 = performance.now();
    let redirected = false;

    const setBody = async (body: string | undefined, bodyBase64: string | undefined, timeoutMsLeft: number) => {
      if (bodyBase64 === undefined && body === undefined) {
        await evaluate(`(window[${REQ}] = null)`, timeoutMsLeft);
        return;
      }
      const b64 = bodyBase64 ?? Buffer.from(body ?? "", "utf8").toString("base64");
      await evaluate(`(window[${REQ}] = { b64: "" })`, timeoutMsLeft);
      for (let off = 0; off < b64.length; off += BODY_CHUNK) {
        const piece = b64.slice(off, off + BODY_CHUNK);
        await evaluate(`void (window[${REQ}].b64 += ${JSON.stringify(piece)})`, timeoutMsLeft);
      }
    };

    const once = async (
      current: Hop,
      bodyBase64: string | undefined,
      remaining: number,
    ): Promise<PageFetchResult & { location?: string }> => {
      const timeoutLeft = Math.max(1000, remaining);
      const payloadBodyBase64 = bodyBase64;
      const payloadBody = current.body;
      await setBody(payloadBody, payloadBodyBase64, timeoutLeft);
      await evaluate(`(window[${RES}] = null)`, timeoutLeft);
      // Enable the Network domain after any re-attach (navigation detaches the debugger), then
      // clear earlier events so a redirect's status and Location belong to this hop.
      await cdp("Network.enable", {}, timeoutLeft);
      await callRpc("bridge.drainEvents", { tabId: tab }, cap(Math.min(5000, timeoutLeft))).catch(() => undefined);
      const script = codexHopScript({
        key: KEY,
        url: current.url,
        method: current.method,
        headers: current.headers,
        credentials: o.credentials ?? "include",
        left: Math.max(1, remaining - 300),
        stream: {
          idle: STREAM_IDLE_MS,
          max: Math.max(0, Math.min(STREAM_MAX_MS, remaining - 500)),
          cap: MAX_BODY_BYTES,
        },
      });
      const fetched = (await evaluate(script, timeoutLeft, true)) as
        | { ok: false; phase?: string; error?: string }
        | {
            ok: true;
            opaque: true;
            url?: string;
          }
        | {
            ok: true;
            opaque: false;
            status: number;
            headers?: Record<string, string>;
            url?: string;
            cut?: "idle" | "time" | "bytes";
            ms?: number;
          }
        | undefined;
      if (!fetched || typeof fetched !== "object")
        throw new Error("the ChatGPT extension returned an unexpected page fetch result");
      if (!fetched.ok) {
        const err = String(fetched.error ?? "unknown error");
        if (/timed out|timeout/i.test(err)) throw timeoutError(timeoutMs, began);
        if (fetched.phase === "fetch") throw new Error(`the page's fetch failed through the ChatGPT extension: ${err}`);
        throw new Error(`the ChatGPT extension could not complete the page fetch: ${err}`);
      }
      if (fetched.opaque) {
        const drained = await callRpc("bridge.drainEvents", { tabId: tab }, cap(Math.min(5000, left())));
        const redirects = redirectsFromEvents(betweenEvents(drained), current);
        if (!redirects.length)
          throw new Error(
            `not following a redirect from ${new URL(current.url).origin}: its answer was not seen in the ChatGPT extension's network capture`,
          );
        if (redirects.length > 1)
          throw new Error(
            `not following a redirect from ${new URL(current.url).origin}: the ChatGPT extension's network capture saw more than one answer for the request, so which one is this call's cannot be told`,
          );
        const answer = redirects[0]!;
        const location = String(answer.location ?? "");
        if (!location)
          throw new Error(
            `not following a redirect from ${new URL(current.url).origin}: its Location header was empty`,
          );
        if (/\[redacted\]/i.test(location))
          throw new Error(
            `not following a redirect from ${new URL(current.url).origin}: the ChatGPT extension's network capture redacted its Location header`,
          );
        return {
          url: current.url,
          headers: current.headers,
          status: answer.status,
          body: "",
          location,
          ms: 0,
        };
      }
      let body = "";
      for (;;) {
        const piece = await evaluate(
          `(window[${RES}] && window[${RES}].body.slice(${body.length}, ${body.length + READ_CHUNK}))`,
          Math.max(1000, left()),
        );
        if (typeof piece !== "string" || !piece.length) break;
        body += piece;
      }
      await evaluate(`(window[${RES}] = null)`, Math.max(1000, left())).catch(() => undefined);
      const cut = fetched.cut;
      const ms = typeof fetched.ms === "number" ? fetched.ms : 0;
      return {
        url: fetched.url || current.url,
        status: fetched.status,
        headers: fetched.headers ?? {},
        body,
        ...(cut ? { truncated: streamCut(cut, ms) } : {}),
        ms,
        location: undefined,
      };
    };

    for (let hops = 0; ; hops++) {
      const remaining = left();
      if (remaining <= 50) throw timeoutError(timeoutMs, began);
      const { location, ...r } = await once(hop, hops === 0 ? o.bodyBase64 : undefined, remaining);
      redirected ||= !!location;
      if (!location || !o.redirect) {
        const { ms: _ms, ...answer } = r;
        return { ...answer, ms: Math.round(performance.now() - t0), redirected };
      }
      hop = await o.redirect(hop, r.status, location, hops);
    }
  } finally {
    if (tab !== undefined) {
      await callRpc("finalizeTabs", { session_id: sid, turn_id: tid, keep: [] }, 5000).catch(() => undefined);
      await callRpc("turnEnded", { session_id: sid, turn_id: tid }, 5000).catch(() => undefined);
    }
  }
}

export { CODEX_SETUP_NEXT };
