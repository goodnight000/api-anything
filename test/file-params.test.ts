import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { verifySite } from "../src/checks.js";
import { call } from "../src/execute.js";
import { buildRequest } from "../src/http.js";
import type { Session } from "../src/session.js";
import { type Operation, parseSite, type Site } from "../src/spec.js";
import { saveSite } from "../src/store.js";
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
const HOME = mkdtempSync(join(tmpdir(), "api-anything-file-params-"));
process.env.API_ANYTHING_HOME = HOME;
after(() => rmSync(HOME, { recursive: true, force: true }));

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

test("a real tier-1 call sends only after write approval, never follows a redirect, and dedupes by the actual bytes", async () => {
  saveSite(upload());
  const bodies: Buffer[] = [];
  const fetchImpl: typeof fetch = async (_url, init) => {
    bodies.push(Buffer.from(init?.body as Uint8Array));
    return new Response(null, { status: 307, headers: { location: "https://example.test/elsewhere" } });
  };
  const opts = { fetchImpl, minIntervalMs: 0, files: { photo: file(Buffer.from([0, 255])) } };
  assert.equal((await call("upload", "post", {}, opts)).class, "refused");
  assert.equal(bodies.length, 0);
  const allowed = { ...opts, allowWrites: true };
  const first = await call("upload", "post", {}, allowed);
  assert.equal(first.write, "may_have_applied", JSON.stringify(first));
  assert.match(first.reason ?? "", /does not follow/);
  assert.equal(bodies.length, 1, "no redirect hop was sent");
  assert.ok(bodies[0]!.includes(Buffer.from([0, 255])));
  assert.equal((await call("upload", "post", {}, allowed)).class, "duplicate");
  assert.equal(bodies.length, 1);
  await call("upload", "post", {}, { ...allowed, files: { photo: file(Buffer.from([0, 254])) } });
  assert.equal(bodies.length, 2, "a different file with the same supplied digest is a different write");
  assert.doesNotMatch(readFileSync(join(HOME, "writes.json"), "utf8"), /AP8=|AP4=/);
});

test("a file op requiring tier 3 is blocked without suggesting the caller raise the tier", async () => {
  const site = upload();
  saveSite({ ...site, operations: [{ ...site.operations[0]!, minTier: 3 }] });
  const r = await call(
    "upload",
    "post",
    {},
    {
      allowWrites: true,
      fetchImpl: async () => assert.fail("must not send"),
      files: { photo: file(Buffer.from("abc")) },
    },
  );
  assert.equal(r.class, "blocked");
  assert.equal(r.write, "not_sent");
  assert.match(r.reason ?? "", /only run at tiers 1 and 2/);
  assert.equal(r.nextCall?.action, "relearn");
});

test("an upload can be proved by a separate read without giving it the upload file", async () => {
  const site = upload();
  saveSite(
    parseSite({
      ...site,
      operations: [
        { ...site.operations[0], readback: { op: "proof", args: {} } },
        {
          name: "proof",
          readOnly: true,
          request: { method: "GET", url: "https://example.test/proof" },
          trigger: { url: "https://example.test" },
          response: { shape: { id: "string" } },
        },
      ],
    }),
  );
  const methods: string[] = [];
  const r = await call(
    "upload",
    "post",
    {},
    {
      again: true,
      allowWrites: true,
      maxTier: 1,
      minIntervalMs: 0,
      files: { photo: file(Buffer.from("abc")) },
      fetchImpl: async (_url, init) => {
        methods.push(init!.method!);
        return Response.json({ id: "file" });
      },
    },
  );
  assert.equal(r.write, "applied", JSON.stringify(r));
  assert.deepEqual(methods, ["POST", "GET"]);
});

test("verify preflights an upload without a stored file example or network sends", async () => {
  saveSite(upload());
  const verified = await verifySite("upload", {
    fetchImpl: async () => assert.fail("verify must not upload a file"),
  });
  const row = verified.results.find((r) => r.op === "post");
  assert.ok(row && "preflight" in row);
  assert.equal(row.preflight.ok, true, JSON.stringify(row.preflight));
  assert.equal(row.preflight.builds, true);
});
