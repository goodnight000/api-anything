/** Which of a page's data requests Playwright did not report, from what the page's DevTools session said. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { missing, sentLog } from "../src/sent.js";
import type { Exchange } from "../src/types.js";

const page = () => {
  const cdp = Object.assign(new EventEmitter(), {
    send: async (_: string, { requestId }: { requestId: string }) => ({ body: `answer ${requestId}` }),
  });
  const sent = sentLog(cdp as never);
  const send = (requestId: string, url: string, more: object = {}, redirectResponse?: object) =>
    cdp.emit("Network.requestWillBeSent", {
      requestId,
      type: "Fetch",
      request: { method: "GET", url, headers: {}, ...more },
      redirectResponse,
    });
  const wire = (requestId: string, headers: object) =>
    cdp.emit("Network.requestWillBeSentExtraInfo", { requestId, headers });
  const answer = (requestId: string) => {
    cdp.emit("Network.responseReceived", { requestId, response: { status: 200, headers: {}, mimeType: "text/plain" } });
    cdp.emit("Network.loadingFinished", { requestId });
  };
  return { sent, send, wire, answer };
};
const reported = (url: string, more: object = {}, resourceType = "fetch"): Exchange => ({
  id: 1,
  resourceType,
  request: { method: "GET", url, headers: {}, ...more },
});

test("of two requests to one address, the one that was not reported is found, with its own answer", async () => {
  const p = page();
  p.send("1", "/graphql", { method: "POST", postData: "a" });
  p.send("2", "/graphql", { method: "POST", postData: "b" });
  p.answer("1");
  p.answer("2");
  const lost = missing(p.sent, [reported("/graphql", { method: "POST", body: "b" })]);
  assert.deepEqual(
    lost.map((s) => s.request.body),
    ["a"],
  );
  assert.equal((await lost[0]!.read()).response?.body, "answer 1");
});

test("a document at the same address does not stand for a request, and a body told in another form does", () => {
  const p = page();
  p.send("1", "/items");
  assert.equal(missing(p.sent, [reported("/items", {}, "document")]).length, 1);
  p.send("2", "/zipped", { method: "POST", postData: "packed" });
  assert.deepEqual(missing(p.sent, [reported("/items"), reported("/zipped", { method: "POST", body: "plain" })]), []);
});

test("each hop of a redirect keeps what it sent itself", async () => {
  const p = page();
  p.send("1", "http://a/start");
  p.wire("1", { Cookie: "a=1" });
  p.send("1", "http://b/end", {}, { status: 302, headers: { Location: "http://b/end" }, mimeType: "" });
  p.wire("1", { Cookie: "b=2" });
  p.answer("1");
  const [first, last] = await Promise.all(missing(p.sent, []).map((s) => s.read()));
  assert.deepEqual([first!.request.headers.cookie, first!.response?.status], ["a=1", 302]);
  assert.deepEqual([last!.request.headers.cookie, last!.response?.body], ["b=2", "answer 1"]);
});
