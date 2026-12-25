/**
 * The documents and data requests a page asked for, as its DevTools session reports them, for the ones Playwright never does: when
 * another run turns request routing on for the browser they share, Playwright (1.66) takes interception as on before
 * Chrome does, and a request announced in between waits for good for a pause that does not come. It only listens:
 * nothing the page sends is held, changed or answered here.
 */
import type { CDPSession } from "playwright-core";
import type { Exchange } from "./types.js";

const TYPES = new Set(["document", "xhr", "fetch"]);

export type Sent = Pick<Exchange, "resourceType" | "request" | "response" | "redirected" | "failed"> & {
  ended: boolean;
  /** when it was sent, by this process's clock (`performance.now()`) */
  at: number;
  /** a document of the page itself, not of a frame in it */
  top: boolean;
  /** what it sent, and the answer it got; without one when it failed */
  read(): Promise<Pick<Exchange, "request" | "response" | "failed">>;
};

const lower = (headers: Record<string, string>) =>
  Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));

type Asked = Pick<Exchange, "resourceType" | "request">;
const sameAddress = (a: Asked, b: Asked) =>
  a.request.url === b.request.url && a.request.method === b.request.method && a.resourceType === b.resourceType;
/** Whether two are the same data request, as far as what was sent tells. */
export const sameRequest = (a: Asked, b: Asked) =>
  sameAddress(a, b) && (a.request.body ?? "") === (b.request.body ?? "");

/** The requests of `sent` that are not among `reported`, each as often as it is missing there. */
export function missing(sent: Sent[], reported: Exchange[]): Sent[] {
  const lost = [...sent];
  let rest = reported.filter((e) => TYPES.has(e.resourceType));
  // by address alone second: a compressed body is reported decoded, and a large one may not be told here
  for (const same of [sameRequest, sameAddress])
    rest = rest.filter((e) => {
      const at = lost.findIndex((s) => same(s, e));
      if (at >= 0) lost.splice(at, 1);
      return at < 0;
    });
  return lost;
}

/** Every document and data request the session's page sends from now on, in order. */
export function sentLog(cdp: Pick<CDPSession, "on" | "send">): Sent[] {
  const all: Sent[] = [];
  /** the page's own frame: the first to load a document, as the session is there before the page goes anywhere */
  let main: string | undefined;
  /** the hop each request is at */
  const latest = new Map<string, Sent>();
  /** what went on the wire, cookies included; it can come before the request itself does */
  const wire = new Map<string, Record<string, string>>();
  const answered = (s: Sent, r: { status: number; headers: Record<string, string>; mimeType: string }) => {
    const headers = lower(r.headers);
    s.response = { status: r.status, headers, contentType: headers["content-type"] ?? r.mimeType };
  };

  cdp.on("Network.requestWillBeSent", (e) => {
    const resourceType = (e.type ?? "").toLowerCase();
    // Playwright reports no data: address either
    if (!TYPES.has(resourceType) || e.request.url.startsWith("data:")) return;
    if (resourceType === "document") main ??= e.frameId;
    const before = latest.get(e.requestId);
    if (before && e.redirectResponse) {
      answered(before, e.redirectResponse);
      before.request.headers = { ...before.request.headers, ...wire.get(e.requestId) };
      before.ended = true;
      wire.delete(e.requestId);
    }
    const { method, url, headers, postData } = e.request;
    const s: Sent = {
      resourceType,
      request: { method, url, headers: lower(headers), ...(postData === undefined ? {} : { body: postData }) },
      ...(e.redirectResponse ? { redirected: true } : {}),
      ended: false,
      at: performance.now(),
      top: resourceType === "document" && e.frameId === main,
      async read() {
        const { request, response, failed } = s;
        // a redirect has no body, and what went on the wire since is the next hop's
        if (latest.get(e.requestId) !== s) return { request, response };
        const sent = { ...request, headers: { ...request.headers, ...wire.get(e.requestId) } };
        if (failed) return { request: sent, failed };
        const r = await cdp.send("Network.getResponseBody", { requestId: e.requestId }).catch(() => undefined);
        const body = r && (r.base64Encoded ? Buffer.from(r.body, "base64").toString("utf8") : r.body);
        return { request: sent, ...(response ? { response: { ...response, body } } : {}) };
      },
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

  return all;
}
