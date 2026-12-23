/** An event stream that is over before the browser is asked to follow it: read whole when it is known to fit. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { readTapped, streamTap } from "../src/browser.js";
import { MAX_BODY_BYTES } from "../src/http.js";

const URL_ = "http://site.example/stream";
const EVENTS = 'data: {"items":["alpha é"]}\n\n';

/** A page's DevTools session whose browser answers the ask to follow a stream with "already finished". */
async function late(
  over: { size?: number | null; end?: "loadingFinished" | "loadingFailed"; base64?: boolean; dropped?: boolean } = {},
) {
  const asked: string[] = [];
  let refuse = () => {};
  const refused = new Promise<never>((_, reject) => {
    refuse = () => reject(new Error("Request with the provided ID has already finished loading"));
  });
  const cdp = Object.assign(new EventEmitter(), {
    send: async (method: string) => {
      asked.push(method);
      if (method === "Network.streamResourceContent") return refused;
      if (method === "Network.getResponseBody")
        return over.base64
          ? { body: Buffer.from(EVENTS).toString("base64"), base64Encoded: true }
          : { body: EVENTS, base64Encoded: false };
      return {};
    },
  });
  const tap = await streamTap({ newCDPSession: async () => cdp as never }, {} as Page);
  const requestId = "1";
  cdp.emit("Network.requestWillBeSent", { requestId, request: { method: "GET" } });
  cdp.emit("Network.responseReceived", {
    requestId,
    response: { url: URL_, mimeType: "text/event-stream", headers: {} },
  });
  // sizes come with no data: the browser hands pieces over only for a stream it follows
  if (over.size !== null)
    cdp.emit("Network.dataReceived", { requestId, dataLength: over.size ?? Buffer.byteLength(EVENTS) });
  cdp.emit(`Network.${over.end ?? "loadingFinished"}`, { requestId });
  const s = (await tap.find("GET", URL_))!;
  if (over.dropped) tap.drop(s);
  refuse();
  const read = await readTapped(s, Date.now() + 5000, new Promise(() => {}));
  return { read, whole: asked.includes("Network.getResponseBody") };
}

test("a short stream that already finished is read whole", async () => {
  assert.deepEqual(await late(), { read: { body: EVENTS }, whole: true });
  assert.deepEqual(await late({ base64: true }), { read: { body: EVENTS }, whole: true });
});

test("one over the body cap or of no said size, one that failed, and one let go of are not asked for", async () => {
  assert.deepEqual(await late({ size: MAX_BODY_BYTES + 1 }), { read: undefined, whole: false });
  assert.deepEqual(await late({ size: null }), { read: undefined, whole: false });
  assert.deepEqual(await late({ end: "loadingFailed" }), { read: undefined, whole: false });
  assert.deepEqual(await late({ dropped: true }), { read: undefined, whole: false });
});
