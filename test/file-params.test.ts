import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRequest } from "../src/http.js";
import type { Session } from "../src/session.js";
import { type Operation, parseSite, type Site } from "../src/spec.js";
import { vetShared } from "../src/vet.js";

const BODY =
  '--B\r\nContent-Disposition: form-data; name="title"\r\n\r\na post\r\n' +
  '--B\r\nContent-Disposition: form-data; name="photo"; filename="x.png"\r\n' +
  "Content-Type: image/png\r\n\r\nOLD\r\n--B--\r\n";

function upload(over: Record<string, unknown> = {}): Site {
  return parseSite({
    name: "upload",
    baseUrl: "https://example.test",
    operations: [
      {
        name: "post",
        readOnly: false,
        request: {
          method: "POST",
          url: "https://example.test/upload",
          headers: { "content-type": "multipart/form-data; boundary=B", "content-length": "999" },
          body: BODY,
        },
        trigger: { url: "https://example.test/new" },
        match: { host: "example.test", path: "/upload" },
        params: [{ name: "photo", type: "file", accept: ["image/png"], maxBytes: 4, ...over }],
        slots: [{ param: "photo", at: ["multipart:photo"] }],
        response: { shape: { id: "string" } },
      },
    ],
  });
}

const file = (data: Buffer, name = "mine.png", type = "image/png") => ({
  name,
  type,
  size: data.length,
  digest: "d",
  data: data.toString("base64"),
});

const session: Session = { cookies: [], values: {} };

test("a file param rebuilds the multipart part with the caller's bytes", () => {
  const op = upload().operations[0]!;
  const req = buildRequest(op, {}, session, undefined, { photo: file(Buffer.from([1, 2, 3, 4])) });
  assert.ok(req.bodyBytes);
  const sent = Buffer.from(req.bodyBytes).toString("latin1");
  assert.match(sent, /name="title"\r\n\r\na post\r\n/);
  assert.match(sent, /name="photo"; filename="mine.png"\r\nContent-Type: image\/png/);
  assert.ok(sent.includes(Buffer.from([1, 2, 3, 4]).toString("latin1")));
  assert.ok(!sent.includes("\r\nOLD\r\n"));
  assert.ok(!Object.keys(req.headers).some((k) => k.toLowerCase() === "content-length"));
});

test("a file param is required, capped by maxBytes, and checked against accept", () => {
  const op = upload().operations[0]!;
  assert.throws(() => buildRequest(op, {}, session), /missing required file param "photo"/);
  assert.throws(() => buildRequest(op, {}, session, undefined, { photo: file(Buffer.alloc(5)) }), /at most 4/);
  assert.throws(
    () => buildRequest(op, {}, session, undefined, { photo: file(Buffer.alloc(1), "a.png", "image/gif") }),
    /must be image\/png/,
  );
});

test("a read cannot carry a file param and a file param has no default or example", () => {
  const write = upload().operations[0]! as Operation;
  assert.throws(
    () => parseSite({ ...upload(), operations: [{ ...write, readOnly: true }] }),
    /a read cannot carry a file param/,
  );
  assert.throws(() => upload({ default: "x" }), /no default or example/);
  assert.throws(() => upload({ example: "x" }), /no default or example/);
  assert.throws(() => upload({ required: false }), /must be required|is required/);
  assert.throws(() => upload({ accept: ["image/png"], type: "string" }), /need a file param/);
});

test("a shared spec cannot carry a file param", () => {
  const op = upload().operations[0]!;
  const r = vetShared({ ...upload(), shared: { from: "registry", sha256: "x" }, operations: [op] });
  assert.ok(
    r.errors.some((e) => /is a file/.test(e)),
    JSON.stringify(r),
  );
});
