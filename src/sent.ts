/**
 * The data requests a page sent, as its DevTools session reports them, for the ones Playwright never does: when
 * another run turns request routing on for the browser they share, Playwright (1.66) takes interception as on before
 * Chrome does, and a request announced in between waits for good for a pause that does not come. It only listens:
 * nothing the page sends is held, changed or answered here.
 */
import type { CDPSession } from "playwright-core";
import type { Exchange } from "./types.js";

type Sent = Pick<Exchange, "resourceType" | "request" | "response" | "redirected" | "failed"> & {
  id: string;
  ended: boolean;
};

const lower = (headers: Record<string, string>) =>
  Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
const keyOf = (r: { method: string; url: string }) => `${r.method} ${r.url}`;

export function sentLog(cdp: Pick<CDPSession, "on" | "send">) {
  const all: Sent[] = [];
  /** the hop each request is at */
  const latest = new Map<string, Sent>();
  /** what went on the wire, cookies included; it can come before the request itself does */
  const wire = new Map<string, Record<string, string>>();
  const answered = (s: Sent, r: { status: number; headers: Record<string, string>; mimeType: string }) => {
    const headers = lower(r.headers);
    s.response = { status: r.status, headers, contentType: headers["content-type"] ?? r.mimeType };
  };

  cdp.on("Network.requestWillBeSent", (e) => {
    if (e.type !== "XHR" && e.type !== "Fetch") return;
    const before = latest.get(e.requestId);
    if (before && e.redirectResponse) {
      answered(before, e.redirectResponse);
      before.request.headers = { ...before.request.headers, ...wire.get(e.requestId) };
      before.ended = true;
      wire.delete(e.requestId);
    }
    const { method, url, headers, postData } = e.request;
    const s: Sent = {
      id: e.requestId,
      resourceType: e.type.toLowerCase(),
      request: { method, url, headers: lower(headers), ...(postData === undefined ? {} : { body: postData }) },
      ...(e.redirectResponse ? { redirected: true } : {}),
      ended: false,
    };
    latest.set(e.requestId, s);
    all.push(s);
  });
  cdp.on("Network.requestWillBeSentExtraInfo", (e) => void wire.set(e.requestId, lower(e.headers)));
  cdp.on("Network.responseReceived", (e) => {
    const s = latest.get(e.requestId);
    if (s) answered(s, e.response);
  });
  const end = (id: string, failed?: string) => {
    const s = latest.get(id);
    if (!s) return;
    if (failed) s.failed = failed;
    s.ended = true;
  };
  cdp.on("Network.loadingFinished", (e) => end(e.requestId));
  cdp.on("Network.loadingFailed", (e) => end(e.requestId, e.errorText || "failed"));

  return {
    /** the requests sent that are not among `reported`, each as often as it is missing there */
    missing(reported: Exchange[]): Sent[] {
      const left = new Map<string, number>();
      for (const e of reported) left.set(keyOf(e.request), (left.get(keyOf(e.request)) ?? 0) + 1);
      return all.filter((s) => {
        const n = left.get(keyOf(s.request)) ?? 0;
        left.set(keyOf(s.request), n - 1);
        return n <= 0;
      });
    },
    /** what a request sent, and the answer it got; without one when it failed */
    async read(s: Sent): Promise<Pick<Exchange, "request" | "response" | "failed">> {
      const request = { ...s.request, headers: { ...s.request.headers, ...wire.get(s.id) } };
      if (s.failed) return { request, failed: s.failed };
      if (latest.get(s.id) !== s) return { request, response: s.response }; // a redirect has no body
      const r = await cdp.send("Network.getResponseBody", { requestId: s.id }).catch(() => undefined);
      const body = r && (r.base64Encoded ? Buffer.from(r.body, "base64").toString("utf8") : r.body);
      return { request, ...(s.response ? { response: { ...s.response, body } } : {}) };
    },
  };
}
