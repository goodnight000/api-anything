import assert from "node:assert/strict";
import { test } from "node:test";
import { getAt, multipartFileFields, setAt, setFileSlots, walk, withoutMultipartFileData } from "../src/codec.js";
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
  assert.throws(() => setAt(r, ["form:organization_id"], "--ZBOUND\r\n"), /multipart boundary/);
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

test("a non-multipart content type with boundary= stays a plain body", () => {
  const body = '--foo\r\nContent-Disposition: form-data; name="q"\r\n\r\nhello\r\n--foo--\r\n';
  const req: Request = {
    method: "POST",
    url: "https://example.test/contact",
    headers: { "content-type": "text/plain; boundary=foo" },
    body,
  };
  const leaves = walk(req);
  assert.ok(!leaves.some((l) => l.at[0]?.startsWith("form")), "the body is not parsed as multipart fields");
  const bodyLeaves = leaves.filter((l) => l.at[0] === "body");
  assert.deepEqual(
    bodyLeaves.map((l) => l.value),
    [body],
  );
  assert.equal(getAt(req, ["body"]), body);
});

test("a real multipart body still parses after the non-multipart guard", () => {
  const body = '--foo\r\nContent-Disposition: form-data; name="q"\r\n\r\nhello\r\n--foo--\r\n';
  const req: Request = {
    method: "POST",
    url: "https://example.test/contact",
    headers: { "content-type": "multipart/form-data; boundary=foo" },
    body,
  };
  assert.equal(getAt(req, ["form:q"]), "hello");
  assert.ok(
    walk(req).some((l) => l.at.join(" ") === "form:q" && l.value === "hello"),
    "the multipart leaf is still walked",
  );
  assert.ok(!walk(req).some((l) => l.at[0] === "body"), "the body is not surfaced as plain text");
  assert.equal(setAt(req, ["form:q"], "changed").body, body.replace("\r\nhello\r\n", "\r\nchanged\r\n"));
});

test("boundary is matched as a parameter, not as a suffix of another parameter", () => {
  const cases = [
    { ct: "multipart/form-data; x-boundary=foo; boundary=bar", boundary: "bar" },
    { ct: 'multipart/form-data; boundary="abc"', boundary: "abc" },
    { ct: "multipart/form-data; boundary=abc", boundary: "abc" },
    { ct: "multipart/form-data; boundary=abc; charset=utf-8", boundary: "abc" },
  ];
  for (const { ct, boundary } of cases) {
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="q"\r\n\r\nhello\r\n--${boundary}--\r\n`;
    const req: Request = {
      method: "POST",
      url: "https://example.test/contact",
      headers: { "content-type": ct },
      body,
    };
    assert.equal(getAt(req, ["form:q"]), "hello", ct);
    assert.ok(
      walk(req).some((l) => l.at.join(" ") === "form:q"),
      ct,
    );
  }
});

test("filename= parts stay parsed but are not walked as string leaves", () => {
  const body =
    '--MIX\r\nContent-Disposition: form-data; name="q"\r\n\r\nhello\r\n' +
    '--MIX\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n' +
    "Content-Type: image/png\r\n\r\nPNGbytes\r\n--MIX--\r\n";
  const req: Request = {
    method: "POST",
    url: "https://example.test/contact",
    headers: { "content-type": "multipart/form-data; boundary=MIX" },
    body,
  };
  const paths = walk(req).map((l) => l.at.join(" "));
  assert.ok(paths.includes("form:q"), "the plain field is still walked");
  assert.ok(!paths.some((p) => p === "form:file" || p.startsWith("form:file ")), "the file is not a string leaf");
  const parsed = ["q", "file"].map((name) => getAt(req, [`form:${name}`]));
  assert.deepEqual(parsed, ["hello", "PNGbytes"]);
  assert.equal(parsed.length, 2, "both parts are still in the parsed tree");
});

test("a body with only a filename= part has no form leaves", () => {
  const body =
    '--MIX\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n' +
    "Content-Type: image/png\r\n\r\nPNGbytes\r\n--MIX--\r\n";
  const req: Request = {
    method: "POST",
    url: "https://example.test/contact",
    headers: { "content-type": "multipart/form-data; boundary=MIX" },
    body,
  };
  const leaves = walk(req);
  assert.ok(!leaves.some((l) => l.at[0]?.startsWith("form")), "no form leaf for the file part");
  assert.ok(!leaves.some((l) => l.at[0] === "body"), "the multipart body is still not a plain leaf");
  assert.equal(getAt(req, ["form:file"]), "PNGbytes", "the part itself is still parsed");
});

test("a value that holds the boundary anywhere is refused, so one arg fills one field", () => {
  const body =
    '--ZBOUNDX\r\nContent-Disposition: form-data; name="comment"\r\n\r\nhello\r\n' +
    '--ZBOUNDX\r\nContent-Disposition: form-data; name="organization_id"\r\n\r\n885922965\r\n--ZBOUNDX--\r\n';
  const req: Request = {
    method: "POST",
    url: "https://example.test/contact",
    headers: { "content-type": "multipart/form-data; boundary=ZBOUNDX" },
    body,
  };
  // older parsers (dicer) read a line that only starts with the delimiter as one
  const injected = 'hi\r\n--ZBOUNDX-A: b\r\nContent-Disposition: form-data; name="role"\r\n\r\nadmin';
  assert.throws(() => setAt(req, ["form:comment"], injected), /multipart boundary/);
  assert.throws(() => setAt(req, ["form:comment"], "mid --ZBOUNDX line"), /multipart boundary/);
  assert.equal(setAt(req, ["form:comment"], "--ZBOUND").body, body.replace("\r\nhello\r\n", "\r\n--ZBOUND\r\n"));
});

test("a file part and a plain field of the same name: walk and getAt/setAt name the same part", () => {
  const body =
    '--MIX\r\nContent-Disposition: form-data; name="f"; filename="a.txt"\r\n\r\nFILEBYTES\r\n' +
    '--MIX\r\nContent-Disposition: form-data; name="f"\r\n\r\nplain\r\n--MIX--\r\n';
  const req: Request = {
    method: "POST",
    url: "https://example.test/contact",
    headers: { "content-type": "multipart/form-data; boundary=MIX" },
    body,
  };
  const leaves = walk(req).filter((l) => l.at[0]?.startsWith("form"));
  assert.deepEqual(
    leaves.map((l) => [l.at.join(" "), l.value]),
    [["form[1]:f", "plain"]],
  );
  assert.equal(getAt(req, ["form[1]:f"]), "plain");
  assert.equal(setAt(req, ["form[1]:f"], "changed").body, body.replace("\r\nplain\r\n", "\r\nchanged\r\n"));
  const star = { ...req, body: body.replace('filename="a.txt"', "filename*=UTF-8''a.txt") };
  assert.deepEqual(
    walk(star)
      .filter((l) => l.at[0]?.startsWith("form"))
      .map((l) => l.at.join(" ")),
    ["form[1]:f"],
  );
});

test("an empty part with no line break before the next delimiter is rewritten in place", () => {
  const body =
    '--B\r\nContent-Disposition: form-data; name="a"\r\n\r\n--B\r\n' +
    'Content-Disposition: form-data; name="b"\r\n\r\nbee\r\n--B--\r\n';
  const req: Request = {
    method: "POST",
    url: "https://example.test/contact",
    headers: { "content-type": "multipart/form-data; boundary=B" },
    body,
  };
  assert.equal(getAt(req, ["form:a"]), "");
  assert.equal(setAt(req, ["form:a"], "").body, body);
  assert.equal(getAt(req, ["form:b"]), "bee");
});

test("a file part gets the caller's bytes and a fresh boundary, and the text fields survive", () => {
  const body =
    '--OLD\r\nContent-Disposition: form-data; name="title"\r\n\r\na post\r\n' +
    '--OLD\r\nContent-Disposition: form-data; name="photo"; filename="captured.png"\r\n' +
    "Content-Type: image/png\r\n\r\nOLD-BYTES\r\n--OLD--\r\n";
  const req: Request = {
    method: "POST",
    url: "https://example.test/upload",
    headers: { "content-type": "multipart/form-data; boundary=OLD" },
    body,
  };
  assert.deepEqual(multipartFileFields(req), [{ field: "photo", filename: "captured.png", type: "image/png" }]);
  const bytes = Buffer.from([0, 1, 2, 255]);
  const file = {
    name: 'bad"\r\nname.png',
    type: "image/png",
    size: bytes.length,
    digest: "d",
    data: bytes.toString("base64"),
  };
  const out = setFileSlots(req, new Map([["multipart:photo", file]]));
  assert.match(out.headers["content-type"]!, /^multipart\/form-data; boundary=[0-9a-f]{32}$/);
  assert.ok(out.bodyBytes);
  const sent = Buffer.from(out.bodyBytes).toString("latin1");
  assert.match(sent, /name="title"\r\n\r\na post\r\n/);
  assert.match(sent, /name="photo"; filename="badname.png"/);
  assert.match(sent, /Content-Type: image\/png/);
  assert.ok(sent.includes(bytes.toString("latin1")));
  assert.ok(!sent.includes("OLD-BYTES"));
  assert.ok(!sent.includes("--OLD"));
  assert.equal(out.body, body, "the learned template keeps the captured bytes");
});

test("a file part needs exactly one matching field", () => {
  const req: Request = {
    method: "POST",
    url: "https://example.test/upload",
    headers: { "content-type": "multipart/form-data; boundary=B" },
    body: '--B\r\nContent-Disposition: form-data; name="photo"; filename="a.png"\r\n\r\nx\r\n--B--\r\n',
  };
  const file = { name: "a.png", type: "image/png", size: 1, digest: "d", data: "eA==" };
  assert.throws(() => setFileSlots(req, new Map([["multipart:missing", file]])), /appears 0 times/);
});

test("file replacements preserve the captured preamble, epilogue and untouched part framing", () => {
  const text = '--B \t\nContent-Disposition: form-data; name="title"\nX-Custom:  one\n\nhello\n';
  const part = (field: string, value: string) =>
    `--B\nContent-Disposition: form-data; name="${field}"; filename="old"\n\n${value}\n`;
  const end = "--B--\t\nepilogue";
  const req: Request = {
    method: "POST",
    url: "https://example.test/upload",
    headers: { "content-type": "multipart/form-data; boundary=B" },
    body: ["preamble\n", text, part("first", "old-first"), part("second", "old-second"), end].join(""),
  };
  const file = (data: string) => ({
    name: "new",
    type: "text/plain",
    size: data.length,
    digest: "",
    data: Buffer.from(data).toString("base64"),
  });
  const sent = setFileSlots(
    req,
    new Map([
      ["multipart:first", file("one")],
      ["multipart:second", file("two")],
    ]),
  );
  const original = Buffer.from(sent.bodyBytes!)
    .toString()
    .replaceAll(sent.headers["content-type"]!.split("=")[1]!, "B");
  assert.equal(
    original,
    ["preamble\n", text, part("first", "one"), part("second", "two"), end]
      .join("")
      .replaceAll('filename="old"\n', 'filename="new"\nContent-Type: text/plain\n'),
  );
  assert.equal(
    withoutMultipartFileData(req).body,
    ["preamble\n", text, part("first", ""), part("second", ""), end].join(""),
  );
});
