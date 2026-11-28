import assert from "node:assert/strict";
import { test } from "node:test";
import { getAt, setAt, walk } from "../src/codec.js";
import type { Request } from "../src/spec.js";

test("multipart form: JSONString and organization_id are separate leaves, and rewrites keep the other bytes", () => {
  const body =
    '--ZBOUND\r\nContent-Disposition: form-data; name="JSONString"\r\n\r\n' +
    '{"contact_name":"example","company_name":"example","tax_treatment":"vat_not_registered"}\r\n' +
    '--ZBOUND\r\nContent-Disposition: form-data; name="organization_id"\r\n\r\n' +
    "885922965\r\n--ZBOUND--\r\n";
  const r: Request = {
    method: "POST",
    url: "https://books.zoho.com/api/v3/contacts",
    headers: { "content-type": "multipart/form-data; boundary=ZBOUND" },
    body,
  };
  const byAt = new Map(walk(r).map((l) => [l.at.join(" "), l]));
  assert.equal(byAt.get("form:JSONString json:/company_name")!.value, "example");
  assert.equal(byAt.get("form:organization_id")!.value, "885922965");
  assert.equal(getAt(r, ["form:JSONString", "json:/company_name"]), "example");
  const changed = setAt(r, ["form:JSONString", "json:/company_name"], "sample");
  assert.equal(changed.body, body.replace('"company_name":"example"', '"company_name":"sample"'));
  const org = setAt(r, ["form:organization_id"], "{cookie:zalb_zid}");
  assert.equal(org.body, body.replace("\r\n885922965\r\n", "\r\n{cookie:zalb_zid}\r\n"));
  const multiline = setAt(r, ["form:organization_id"], "a\r\nb");
  assert.equal(multiline.body, body.replace("\r\n885922965\r\n", "\r\na\r\nb\r\n"));

  // a boundary inside a value is data unless it starts a line and ends it there
  const embedded = { ...r, body: body.replace("885922965", "uses --ZBOUND here") };
  assert.equal(getAt(embedded, ["form:organization_id"]), "uses --ZBOUND here");
  assert.equal(
    setAt(embedded, ["form:organization_id"], "replaced").body,
    embedded.body.replace("uses --ZBOUND here", "replaced"),
  );
  assert.throws(() => setAt(r, ["form:organization_id"], "--ZBOUND\r\n"), /boundary line/);
});

test("multipart padding on a delimiter line is kept while the captured field is rewritten", () => {
  const closing = "--PAD-- \t\r\n";
  const body = `--PAD \t\r\nContent-Disposition: form-data; name="sample"\r\n\r\nexample\r\n${closing}`;
  const req: Request = {
    method: "POST",
    url: "https://example.test/contact",
    headers: { "content-type": "multipart/form-data; boundary=PAD" },
    body,
  };
  assert.equal(getAt(req, ["form:sample"]), "example");
  const updated = setAt(req, ["form:sample"], "updated");
  assert.equal(getAt(updated, ["form:sample"]), "updated");
  assert.equal(updated.body, body.replace("\r\nexample\r\n", "\r\nupdated\r\n"));
  assert.ok(updated.body.endsWith(closing), "the padded closing line is untouched");
});

test("a multipart body declared but not parsed is refused, not rewritten as URL-encoded", () => {
  const req: Request = {
    method: "POST",
    url: "https://example.test/contact",
    headers: { "content-type": "multipart/form-data; boundary=PAD" },
    body: '--PAD\r\nContent-Disposition: form-data; name="sample"\r\n\r\nexample',
  };
  assert.throws(() => getAt(req, ["form:sample"]), /multipart form body cannot be parsed/);
  assert.throws(() => setAt(req, ["form:sample"], "updated"), /multipart form body cannot be parsed/);
});
