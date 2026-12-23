/** Reads that answer a file: the bytes as they came, where they go and where they never do. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { callReads } from "../src/batch.js";
import { browserAvailable, closeBrowser, keepBrowserWarm } from "../src/browser.js";
import { verifySite } from "../src/checks.js";
import { judge } from "../src/classify.js";
import { generateClient } from "../src/clientgen.js";
import { outputOf } from "../src/describe.js";
import { type CallOptions, type CallResult, call } from "../src/execute.js";
import { type FileData, plainName } from "../src/files.js";
import { parseHar } from "../src/har.js";
import { addOperation, loadCapture } from "../src/heal.js";
import { learnSite } from "../src/learnsite.js";
import { createServer } from "../src/mcp.js";
import { saveFile } from "../src/savefile.js";
import { opDataSchema } from "../src/schema.js";
import { serve } from "../src/serve.js";
import { loadSession, saveSession } from "../src/session.js";
import { parseSite, type Site } from "../src/spec.js";
import { clearCoolDown, loadSite, saveSite } from "../src/store.js";
import { vetShared } from "../src/vet.js";
import { FILE_BYTES, type Fixture, startFixture } from "./fixture/server.js";

const HOME = mkdtempSync(join(tmpdir(), "api-anything-files-"));
process.env.API_ANYTHING_HOME = HOME;
delete process.env.API_ANYTHING_FILES_DIR;
const ROOT = fileURLToPath(new URL("..", import.meta.url));
let folders = 0;
const folder = () => {
  const dir = join(HOME, `out-${++folders}`);
  mkdirSync(dir);
  return dir;
};
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const fast = { minIntervalMs: 0 };

/** Not UTF-8, with a NUL and text a page would be judged by. */
const PDF = FILE_BYTES("report one");

const spec = (base: string, over: Record<string, unknown> = {}, response: Record<string, unknown> = {}): Site =>
  parseSite({
    name: "docs",
    baseUrl: base,
    operations: [
      {
        name: "getDoc",
        readOnly: true,
        request: { method: "GET", url: `${base}/files/attachment?filename=alpha` },
        slots: [{ param: "filename", at: ["query:filename"] }],
        params: [{ name: "filename", example: "alpha" }],
        trigger: { url: `${base}/files/page?doc={filename}` },
        match: { method: "GET", host: new URL(base).hostname, path: "/files/attachment" },
        response: { format: "file", ...response },
        ...over,
      },
    ],
  });

const BASE = "https://example.test";
/** One tier-1 call of the op, its site answered by `answer`. */
async function answered(
  answer: () => Response | Promise<Response>,
  opts: CallOptions = {},
  response: Record<string, unknown> = {},
  args: Record<string, unknown> = { filename: "alpha" },
): Promise<CallResult> {
  saveSite(spec(BASE, {}, response));
  clearCoolDown("docs");
  return call("docs", "getDoc", args, { ...fast, maxTier: 1, fetchImpl: async () => answer(), ...opts });
}
const pdf = (headers: Record<string, string> = {}, body: Uint8Array = PDF, status = 200) =>
  new Response(body as unknown as BodyInit, { status, headers: { "content-type": "application/pdf", ...headers } });

/** Every file under `dir`, whole, with its path. */
function* contentsOf(dir: string, skip: string[] = []): Generator<[string, Buffer]> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (skip.includes(path)) continue;
    const st = lstatSync(path);
    if (st.isDirectory()) yield* contentsOf(path, skip);
    else if (st.isFile()) yield [path, readFileSync(path)];
  }
}
/** No file api-anything keeps holds the bytes: as they are, in base64, or as the text they decode to. */
function nowhere(bytes: Buffer): void {
  // the directories the tests named, and Chrome's own profile, whose cache is the browser's
  const skip = readdirSync(HOME)
    .filter((f) => f.startsWith("out-") || f === "profile")
    .map((f) => join(HOME, f));
  const middle = bytes.subarray(9, 60);
  const forms = [middle, Buffer.from(bytes.toString("base64").slice(12, 60)), Buffer.from("FILE-MARK")];
  for (const [path, data] of contentsOf(HOME, skip))
    for (const [i, f] of forms.entries()) assert.equal(data.includes(f), false, `${path} holds the file (form ${i})`);
}

let fx: Fixture;
before(async () => {
  keepBrowserWarm();
  fx = await startFixture();
});
after(async () => {
  await closeBrowser();
  await fx.close();
  rmSync(HOME, { recursive: true, force: true, maxRetries: 5 });
});

test("a file response is for reads, alone, with accept and maxBytes its only settings", () => {
  const bad = (over: Record<string, unknown>, response: Record<string, unknown> = {}) =>
    assert.throws(() => spec(BASE, over, response));
  assert.equal(spec(BASE, {}, { accept: ["image/*", "application/pdf"], maxBytes: 10 }).operations[0]!.minTier, 1);
  assert.throws(() => spec(BASE, { readOnly: false }), /a write cannot answer with a file/);
  assert.throws(() => spec(BASE, { paging: { param: "filename" } }), /no pages/);
  for (const field of [{ extract: "a" }, { pick: ["a"] }, { shape: { a: "string" } }, { key: "id" }]) bad({}, field);
  bad({}, { accept: ["pdf"] });
  bad({}, { maxBytes: 0 });
  assert.throws(() => spec(BASE, { response: { format: "json", accept: ["image/png"] } }), /need a file response/);
});

test("a shared spec cannot answer with a file, and neither can a readback it carries", () => {
  const site = spec(BASE);
  assert.ok(vetShared(site).errors.some((e) => /answers with a file/.test(e)));
  const read = { ...site.operations[0]!, name: "proof" };
  const write = parseSite({
    ...site,
    operations: [
      {
        ...site.operations[0]!,
        name: "post",
        readOnly: false,
        response: { format: "json" },
        readback: { read, args: {} },
      },
    ],
  });
  assert.ok(vetShared(write).errors.some((e) => /answers with a file/.test(e)));
});

test("tier 1 follows the redirect to a temporary address and saves the same bytes", async () => {
  saveSite(spec(fx.url));
  const dir = folder();
  const r = await call("docs", "getDoc", { filename: "report one" }, { ...fast, maxTier: 1, filesDir: dir });
  assert.equal(r.ok, true, JSON.stringify(r));
  const path = join(realpathSync(dir), "report one.pdf");
  assert.deepEqual(r.data, {
    name: "report one.pdf",
    type: "application/pdf",
    bytes: PDF.length,
    sha256: sha(PDF),
    path,
  });
  assert.equal(r.next, undefined);
  assert.ok(readFileSync(path).equals(PDF));
  if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(dir), ["report one.pdf"], "no temporary file is left");
});

test("without a directory the call is ok with the metadata and how to get the file; the library can take the bytes", async () => {
  const bare = await answered(() => pdf());
  assert.equal(bare.ok, true);
  assert.deepEqual(bare.data, { name: "getDoc.pdf", type: "application/pdf", bytes: PDF.length, sha256: sha(PDF) });
  assert.match(bare.next ?? "", /--files-dir/);
  assert.equal("fileBytes" in bare, false);
  const lib = await answered(() => pdf(), { fileBytes: true });
  assert.ok(Buffer.from(lib.fileBytes!).equals(PDF));
  assert.equal(lib.next, undefined);
});

test("the bytes are in no answer, kept answer, snapshot, log or ledger", async () => {
  const dir = folder();
  const opts = { filesDir: dir, maxAgeMs: 60_000, changes: true, view: { maxChars: 256, fields: ["name", "sha256"] } };
  const first = await answered(() => pdf(), opts);
  assert.equal(first.changes && "first" in first.changes, true, JSON.stringify(first));
  assert.ok((first.data as FileData).path, "a view keeps where the file went");
  assert.equal(JSON.stringify(first).includes("FILE-MARK"), false);
  // the same file again is no change, though it was saved under another name
  const again = await answered(() => pdf(), opts);
  assert.equal(again.cached, undefined);
  const { added, removed, changed } = again.changes as { added: unknown[]; removed: unknown[]; changed: unknown[] };
  assert.deepEqual([added, removed, changed], [[], [], []], JSON.stringify(again));
  assert.equal(readdirSync(dir).length, 2, "a kept answer has no bytes, so a call with a directory asks the site");
  // with nowhere to put a file, the kept metadata answers
  const kept = await answered(() => assert.fail("must not send"), { maxAgeMs: 60_000 });
  assert.equal(kept.cached, true);
  assert.equal((kept.data as FileData).path, undefined);
  const quiet = await answered(() => pdf(), { filesDir: dir, changesOnly: true });
  assert.equal(quiet.data, undefined);
  assert.equal(readdirSync(dir).length, 2, "changesOnly saves nothing");
  assert.ok(existsSync(join(HOME, "calls.jsonl")) && existsSync(join(HOME, "snapshots")));
  nowhere(PDF);
});

test("a name the site chose becomes one plain name", () => {
  for (const [raw, name] of [
    ["../../x", "x"],
    ["a/b", "b"],
    ["..\\..\\evil.exe", "evil.exe"],
    ["C:\\docs\\a.pdf", "a.pdf"],
    ["/etc/passwd", "passwd"],
    ["a\0b.pdf", "ab.pdf"],
    ["a\r\nb\u202efdp.exe", "abfdp.exe"],
    ["CON", "_CON"],
    ["con.pdf", "_con.pdf"],
    ["nul .txt", "_nul .txt"],
    ["LPT1.tar.gz", "_LPT1.tar.gz"],
    ["console.log", "console.log"],
    [".bashrc", "bashrc"],
    ["...hidden.", "hidden"],
    ["a:b?.pdf", "a_b_.pdf"],
    ["  spaced.pdf  ", "spaced.pdf"],
    ["\u7b2c\u4e00\u7ae0.pdf", "\u7b2c\u4e00\u7ae0.pdf"],
  ] as const)
    assert.equal(plainName(raw), name, JSON.stringify(raw));
  for (const raw of ["", "..", "../..", "/", ". .", "\0"]) assert.equal(plainName(raw), undefined, JSON.stringify(raw));
  for (const long of [`${"x".repeat(5000)}.pdf`, `${"\u7ae0".repeat(3000)}.pdf`, `${"\u{1F600}".repeat(900)}.pdf`]) {
    const name = plainName(long)!;
    assert.ok(Buffer.byteLength(name) <= 120, String(Buffer.byteLength(name)));
    assert.doesNotMatch(name, /\ufffd/);
    assert.doesNotMatch(name, /\p{Cs}/u, "no code point was cut in half");
  }
  assert.match(plainName(`${"y".repeat(300)}.pdf`)!, /y\.pdf$/);
});

test("the name comes from Content-Disposition, else the address, else the operation, and stays in the directory", async () => {
  const dir = realpathSync(folder());
  const saved = async (headers: Record<string, string>, url?: string) => {
    const r = await answered(
      () => {
        const res = pdf(headers);
        if (url) Object.defineProperty(res, "url", { value: url });
        return res;
      },
      { filesDir: dir },
    );
    assert.equal(r.ok, true, JSON.stringify(r));
    const { path, name } = r.data as Required<FileData>;
    assert.equal(join(dir, name), path);
    rmSync(path);
    return name;
  };
  const disposition = (v: string) => saved({ "content-disposition": v });
  assert.equal(await disposition('attachment; filename="../../x"'), "x");
  assert.equal(await disposition('attachment; filename="a/b"'), "b");
  assert.equal(await disposition("attachment; filename=plain.pdf; size=3"), "plain.pdf");
  assert.equal(
    await disposition("attachment; filename=\"old.pdf\"; filename*=UTF-8''%e7%ab%a0%2F..%2Fnew.pdf"),
    "new.pdf",
  );
  assert.equal(await disposition("attachment; filename*=UTF-8''a%00b.pdf"), "ab.pdf");
  assert.equal(await disposition("attachment; filename*=UTF-8''%ff; filename=ok.pdf"), "ok.pdf");
  assert.equal(await disposition('attachment; filename="say \\"hi\\".pdf"'), "say _hi_.pdf");
  assert.equal(
    await disposition(`attachment; filename="${Buffer.from("\u7ae0.pdf").toString("latin1")}"`),
    "\u7ae0.pdf",
  );
  assert.equal(await disposition('attachment; filename=".."'), "getDoc.pdf");
  assert.equal(await saved({}, `${BASE}/files/scan%2F..%2Ftwo.pdf?sig=1`), "two.pdf");
  assert.equal(await saved({}, `${BASE}/download.php?id=3`), "download.pdf");
  assert.equal(await saved({}, `${BASE}/tmp/9f3a7c`), "getDoc.pdf");
});

test("a taken name takes a number, and neither a file nor a link in the directory is written through", async () => {
  const dir = realpathSync(folder());
  const outside = join(folder(), "victim");
  writeFileSync(join(dir, "a.pdf"), "mine");
  symlinkSync(outside, join(dir, "a-2.pdf"));
  const r = await answered(() => pdf({ "content-disposition": "attachment; filename=a.pdf" }), { filesDir: dir });
  assert.equal((r.data as FileData).path, join(dir, "a-3.pdf"));
  assert.equal(readFileSync(join(dir, "a.pdf"), "utf8"), "mine");
  assert.equal(existsSync(outside), false, "the dangling link was not followed");
  assert.deepEqual(
    await Promise.all(Array.from({ length: 8 }, async () => saveFile(dir, "b", PDF))).then((l) => new Set(l).size),
    8,
  );
});

test("a directory that is a link is resolved; one that cannot be used is said before anything is sent", async () => {
  const real = realpathSync(folder());
  const link = `${real}-link`;
  symlinkSync(real, link, "dir");
  const r = await answered(() => pdf(), { filesDir: link });
  assert.equal((r.data as FileData).path, join(real, "getDoc.pdf"));
  for (const filesDir of [join(real, "none"), join(real, "getDoc.pdf")]) {
    const no = await answered(() => assert.fail("must not send"), { filesDir });
    assert.deepEqual([no.ok, no.class, no.retry], [false, "error", "after_fix"], JSON.stringify(no));
    assert.match(no.reason ?? "", /files directory .*nothing was sent/);
  }
});

test("a sign-in page, a challenge, an error or JSON in place of the file is judged, and nothing is written", async () => {
  const dir = folder();
  const got = async (answer: () => Response, response = {}) => {
    const r = await answered(answer, { filesDir: dir }, response);
    assert.equal(r.ok, false, JSON.stringify(r));
    return r;
  };
  const html = (body: string, status = 200) =>
    new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });
  const signIn = '<!doctype html><form action="/login"><input name="user"><input type="password" name="p"></form>';
  assert.equal((await got(() => html(signIn))).class, "auth");
  assert.equal((await got(() => html(signIn), { accept: ["text/html"] })).class, "auth");
  assert.equal((await got(() => html("<title>Just a moment...</title>", 403))).class, "blocked");
  assert.equal((await got(() => new Response("slow down", { status: 429 }))).class, "rate");
  assert.equal((await got(() => pdf({}, PDF, 401))).class, "auth");
  assert.equal((await got(() => Response.json({ message: "Please log in" }))).class, "auth");
  // the example args answer the same way, so nothing says these args are wrong
  const other = await got(() => html("<!doctype html><p>No such document</p>"));
  assert.equal(other.class, "drift");
  assert.match(other.reason ?? "", /text\/html where a file was expected/);
  assert.equal((await got(() => Response.json({ ok: true }))).class, "drift");
  const png = await got(() => pdf({ "content-type": "image/png" }), { accept: ["application/pdf"] });
  assert.match(png.reason ?? "", /image\/png where a file \(application\/pdf\) was expected/);
  assert.equal(png.reason!.includes("FILE-MARK"), false);
  const untyped = await got(() => {
    const res = html(signIn);
    res.headers.delete("content-type");
    return res;
  });
  assert.equal(untyped.class, "auth");
  assert.deepEqual(readdirSync(dir), []);
});

test("accept names the types that are the file, a page's too", async () => {
  const any = await answered(() => pdf({ "content-type": "IMAGE/PNG" }), {}, { accept: ["image/*"] });
  assert.equal((any.data as FileData).type, "image/png");
  const json = await answered(() => Response.json({ rows: [1] }), {}, { accept: ["application/json"] });
  assert.deepEqual([json.ok, (json.data as FileData).bytes], [true, 12], JSON.stringify(json));
  // words in a file's own bytes make no wall of it
  const words = Buffer.from("%PDF captcha-delivery.com login_required rate limit");
  assert.equal((await answered(() => pdf({}, words))).ok, true);
});

test("an accepted JSON file sent to be saved is the file, whatever it says; the same answer in the page is judged", async () => {
  const report = JSON.stringify({ data: null, errors: [{ message: "FILE-MARK private entry" }] });
  const json = (headers: Record<string, string>) => () =>
    new Response(report, { headers: { "content-type": "application/json", ...headers } });
  const accept = { accept: ["application/json"] };
  const saved = await answered(json({ "content-disposition": "attachment; filename=report.json" }), {}, accept);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal((saved.data as { name: string }).name, "report.json");
  assert.ok(!JSON.stringify(saved).includes("FILE-MARK"));
  assert.equal((await answered(json({}), {}, accept)).class, "error");
});

test("a name that holds the session's own value, or a credential's shape, is not the file's", async () => {
  const dir = mkdtempSync(join(HOME, "out-"));
  const value = randomBytes(16).toString("hex");
  saveSession("docs", {
    ...loadSession("docs"),
    cookies: [{ name: "sid", value, domain: "example.test", path: "/", expires: -1, httpOnly: true, secure: true }],
  });
  try {
    const r = await answered(() => pdf({ "content-disposition": `attachment; filename="${value}.pdf"` }), {
      filesDir: dir,
      changes: true,
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal((r.data as { name: string }).name, "getDoc.pdf");
    assert.ok(!JSON.stringify(r).includes(value));
    assert.deepEqual(readdirSync(dir), ["getDoc.pdf"]);
  } finally {
    saveSession("docs", { ...loadSession("docs"), cookies: [] });
  }
});

test("an empty body, a part of the file and one too large are errors", async () => {
  const dir = folder();
  const empty = await answered(() => pdf({}, new Uint8Array()), { filesDir: dir });
  assert.equal(empty.class, "error");
  assert.match(empty.reason ?? "", /empty body/);
  assert.equal((await answered(() => new Response(null, { status: 204 }), { filesDir: dir })).class, "error");
  assert.match((await answered(() => pdf({}, PDF, 206), { filesDir: dir })).reason ?? "", /part of the file/);
  for (const headers of [{}, { "content-length": String(PDF.length) }] as Record<string, string>[]) {
    const big = await answered(() => pdf(headers), { filesDir: dir }, { maxBytes: 8 });
    assert.equal(big.class, "error");
    assert.match(big.next ?? "", /larger than api-anything reads/);
  }
  // maxBytes is the file's: a longer page in its place is still read, for what it says
  const page = await answered(
    () => new Response(`<!doctype html><input type="password">`, { headers: { "content-type": "text/html" } }),
    {},
    { maxBytes: 8 },
  );
  assert.equal(page.class, "auth");
  assert.deepEqual(readdirSync(dir), []);
});

test("tier 3 is refused, and args the site has no file for are told from drift", async () => {
  saveSite(spec(BASE, { minTier: 3 }));
  const r = await call(
    "docs",
    "getDoc",
    { filename: "x" },
    { maxTier: 3, fetchImpl: async () => assert.fail("no send") },
  );
  assert.deepEqual([r.class, r.tier, r.nextCall?.action], ["blocked", 3, "relearn"], JSON.stringify(r));
  assert.match(r.reason ?? "", /reads that answer a file can only run at tiers 1 and 2/);
  saveSite(spec(fx.url));
  const none = await call("docs", "getDoc", { filename: "missing" }, { ...fast, maxTier: 1 });
  assert.equal(none.class, "input", JSON.stringify(none));
});

test("verify passes a file read, and calls it with nowhere to save", async () => {
  saveSite(spec(fx.url));
  const r = await verifySite("docs", fast);
  assert.deepEqual(
    r.results.map((x) => ("outcome" in x ? x.outcome : x)),
    ["pass"],
    JSON.stringify(r),
  );
});

test("the schema, the hints and the generated client describe the file's data", () => {
  const site = spec(BASE);
  const op = site.operations[0]!;
  assert.deepEqual(Object.keys(outputOf(op.response).fields), ["name", "type", "bytes", "sha256", "path"]);
  const res = { status: 200, headers: { "content-type": "application/pdf" }, body: "", bytes: PDF };
  const data = judge(op, res).data;
  const valid = new AjvJsonSchemaValidator().getValidator(opDataSchema(op))(data);
  assert.equal(valid.valid, true, JSON.stringify(valid));
  assert.match(
    generateClient(site),
    /export interface GetDocData \{\n {2}name\?: string;\n {2}"type"\?: string;\n {2}bytes\?: number;/,
  );
});

test("the CLI saves under --files-dir or API_ANYTHING_FILES_DIR, and batch does too", async () => {
  saveSite(spec(fx.url));
  const cli = (env: Record<string, string>, ...args: string[]) =>
    new Promise<{ code: number; out: CallResult; err: string }>((resolve) =>
      execFile(
        process.execPath,
        ["--import", "tsx", join(ROOT, "src", "cli.ts"), ...args],
        { cwd: ROOT, env: { ...process.env, ...env } },
        (err, stdout, stderr) =>
          resolve({ code: err ? Number(err.code ?? 1) : 0, out: JSON.parse(stdout) as CallResult, err: stderr }),
      ),
    );
  const args = ["call", "docs", "getDoc", "filename=report one", "--max-tier", "1", "--min-interval", "0"];
  const [flag, env] = [folder(), folder()];
  const [one, two, three, bad] = await Promise.all([
    cli({}, ...args, "--files-dir", flag),
    cli({ API_ANYTHING_FILES_DIR: env }, ...args),
    cli({}, ...args),
    cli({}, "mcp", "--files-dir", join(flag, "none")),
  ]);
  assert.ok(readFileSync((one.out.data as Required<FileData>).path).equals(PDF), JSON.stringify(one));
  assert.equal((two.out.data as FileData).path, join(realpathSync(env), "report one.pdf"));
  assert.deepEqual([three.code, (three.out.data as FileData).path], [0, undefined]);
  assert.match(three.out.next ?? "", /--files-dir/);
  assert.equal(bad.code, 1);
  const dir = folder();
  for await (const r of callReads([{ site: "docs", op: "getDoc", args: { filename: "alpha" } }], {
    ...fast,
    filesDir: dir,
  }))
    assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(readdirSync(dir), ["alpha.pdf"]);
});

test("MCP and serve save only where they were started to: no tool names a directory", async () => {
  saveSite(spec(fx.url));
  const dir = realpathSync(folder());
  for (const filesDir of [undefined, dir]) {
    const server = createServer({ filesDir });
    const client = new Client({ name: "probe", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await client.connect(b);
    try {
      const { tools } = await client.listTools();
      assert.equal(JSON.stringify(tools.map((t) => t.inputSchema)).includes("ilesDir"), false);
      const input = { site: "docs", op: "getDoc", args: { filename: "report one" }, maxTier: 1 };
      const r = await client.callTool({ name: "call_operation", arguments: { ...input, filesDir: HOME } });
      const text = (r.content as { text: string }[])[0]!.text;
      const out = JSON.parse(text) as CallResult;
      if (!filesDir) {
        // an argument the tool does not have is refused or ignored; either way nothing is saved
        assert.equal((out.data as FileData | undefined)?.path, undefined, text);
        assert.match(out.next ?? "", /start the MCP server or serve with --files-dir/);
      } else assert.equal((out.data as FileData).path, join(dir, "report one.pdf"), text);
      assert.equal(text.includes("FILE-MARK") || text.includes(PDF.toString("base64").slice(12, 60)), false);
    } finally {
      await client.close();
      await server.close();
    }
  }
  const rest = await serve({ port: 0, token: "t".repeat(64), log: () => {}, filesDir: dir });
  try {
    const headers = { authorization: `Bearer ${"t".repeat(64)}`, "content-type": "application/json" };
    const post = await fetch(`${rest.url}/v1/call/docs/getDoc`, {
      method: "POST",
      headers,
      body: JSON.stringify({ args: { filename: "report one" }, maxTier: 1 }),
    });
    const out = (await post.json()) as CallResult;
    assert.equal((out.data as FileData).path, join(dir, "report one-2.pdf"), JSON.stringify(out));
    const doc = (await (await fetch(`${rest.url}/openapi.json`, { headers })).json()) as Record<string, never>;
    assert.match(
      JSON.stringify(doc["paths" as never]["/v1/call/docs/getDoc" as never]),
      /"sha256":\{"type":"string"\}/,
    );
  } finally {
    await rest.close();
  }
});

test("a file read is learned from a HAR: the request the site was asked, not where it redirected", async () => {
  const entry = (url: string, status: number, headers: Record<string, string>, type = "") => ({
    request: { method: "GET", url, headers: [{ name: "Range", value: "bytes=0-65535" }] },
    response: {
      status,
      headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
      content: { mimeType: type, text: type === "application/pdf" ? PDF.toString("base64") : "", encoding: "base64" },
    },
  });
  const signed = `${BASE}/tmp/9c1?signature=Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA`;
  const har = parseHar({
    log: {
      entries: [
        entry(`${BASE}/view?filename=alpha-report`, 200, { "content-type": "text/html" }, "text/html"),
        entry(`${BASE}/thumb/alpha-report.png`, 200, { "content-type": "image/png" }, "image/png"),
        entry(`${BASE}/DisplayAttachment?filename=alpha-report`, 302, { location: signed }),
        entry(signed, 206, { "content-type": "application/pdf" }, "application/pdf"),
      ],
    },
  });
  // the image is served to an <img>
  har.exchanges[1]!.resourceType = "image";
  const learn = (id?: number, response: Record<string, unknown> = { format: "file" }) =>
    addOperation({
      site: "hardocs",
      op: "getDoc",
      examples: [{ filename: "alpha-report" }],
      readsOnly: true,
      response,
      from: { capture: har, id },
    });
  for (const id of [undefined, 3, 4]) {
    const r = await learn(id);
    assert.equal(r.operation.request.url, `${BASE}/DisplayAttachment?filename=alpha-report`);
    assert.deepEqual(r.operation.response, { format: "file" });
    assert.equal("range" in r.operation.request.headers, false);
    assert.deepEqual(r.preview?.first, { name: "getDoc.pdf", type: "application/pdf" });
    assert.equal(
      r.warnings.some((w) => /where request 3 was redirected/.test(w)),
      id === 4,
      r.warnings.join("\n"),
    );
  }
  assert.equal(readFileSync(join(HOME, "sites", "hardocs.json"), "utf8").includes("signature"), false);
  await assert.rejects(learn(1), /answered HTTP 200, text\/html, which is no file; answered with a file: 3/);
  // limits set by hand are kept when it is learned again
  const site = loadSite("hardocs")!.site;
  const op = site.operations[0]!;
  saveSite({
    ...site,
    operations: [{ ...op, response: { format: "file", accept: ["application/pdf"], maxBytes: 99 } }],
  });
  assert.deepEqual((await learn()).operation.response, { format: "file", accept: ["application/pdf"], maxBytes: 99 });
});

describe("in the browser", { skip: !browserAvailable() && "no Chromium browser installed" }, () => {
  test("tier 2 fetches in the page and gets the same bytes, and the same refusals", async () => {
    saveSite(spec(fx.url, { minTier: 2 }));
    const dir = folder();
    const r = await call("docs", "getDoc", { filename: "report one" }, { ...fast, filesDir: dir });
    assert.deepEqual([r.ok, r.tier], [true, 2], JSON.stringify(r));
    const data = r.data as Required<FileData>;
    assert.deepEqual([data.name, data.bytes, data.sha256], ["report one.pdf", PDF.length, sha(PDF)]);
    assert.ok(readFileSync(data.path).equals(PDF));
    const page = await call("docs", "getDoc", { filename: "signin" }, { ...fast, maxTier: 2, filesDir: dir });
    assert.equal(page.class, "auth", JSON.stringify(page));
    saveSite(spec(fx.url, { minTier: 2 }, { maxBytes: 8 }));
    const big = await call("docs", "getDoc", { filename: "report one" }, { ...fast, maxTier: 2, filesDir: dir });
    assert.match(big.next ?? "", /larger than api-anything reads/, JSON.stringify(big));
    assert.deepEqual(readdirSync(dir), ["report one.pdf"]);
  });

  test("tier 2 reads a file whose length the site sends twice", async () => {
    const request = { method: "GET", url: `${fx.url}/files/twice.pdf?filename=alpha` };
    saveSite(spec(fx.url, { minTier: 2, request, match: { method: "GET", path: "/files/twice.pdf" } }));
    const r = await call("docs", "getDoc", { filename: "alpha" }, { ...fast, maxTier: 2, fileBytes: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(Buffer.from(r.fileBytes!).equals(FILE_BYTES("alpha")));
  });

  test("a file read whose address moved heals by recapture and keeps its response", async () => {
    const site = spec(fx.url, {}, { maxBytes: 100_000 });
    const op = site.operations[0]!;
    saveSite({
      ...site,
      operations: [
        {
          ...op,
          request: { ...op.request, url: `${fx.url}/files/moved?filename=alpha` },
        },
      ],
    });
    const r = await call("docs", "getDoc", { filename: "report one" }, { ...fast, fileBytes: true });
    assert.deepEqual([r.ok, r.healed, r.tier], [true, true, 1], JSON.stringify(r));
    assert.ok(Buffer.from(r.fileBytes!).equals(PDF));
    assert.deepEqual(loadSite("docs")!.site.operations[0]!.response, { format: "file", maxBytes: 100_000 });
  });

  // Each learns an op of its own, and most of its time is a page's waits. None has a guard, so none needs
  // shareBrowser()'s route, and Chrome's cache stays on: a file fetched before is learned from it too.
  describe("learned side by side", { concurrency: 5 }, () => {
    for (const [op, from, page] of [
      ["fromPage", "a page that fetches it", "/files/page?doc={doc}"],
      ["fromLink", "the file's own address, a download", "/files/attachment?filename={doc}"],
      ["inline", "the file's own address, shown in the page", "/files/inline/{doc}.pdf"],
    ] as const)
      test(`add learns one from ${from}`, async () => {
        const r = await addOperation({
          site: "learned",
          op,
          trigger: { url: `${fx.url}${page}` },
          examples: [{ doc: "alpha-one" }, { doc: "bravo-two" }],
          response: { format: "file" },
        });
        assert.deepEqual(r.operation.response, { format: "file" }, op);
        assert.equal(
          r.warnings.some((w) => /ambiguous/.test(w)),
          false,
          r.warnings.join("\n"),
        );
        assert.equal(r.operation.minTier, 1, `${op}: ${r.warnings.join("\n")}`);
        assert.match(r.operation.request.url, op === "inline" ? /\/files\/inline\// : /\/files\/attachment\?filename=/);
        for (const id of r.captures) assert.ok(loadCapture(id).exchanges.length);
        const got = await call("learned", op, { doc: "charlie" }, { ...fast, maxTier: 1, fileBytes: true });
        assert.ok(got.ok && Buffer.from(got.fileBytes!).equals(FILE_BYTES("charlie")), `${op}: ${JSON.stringify(got)}`);
      });

    test("a download that is text is in no capture of the run that learned it", async () => {
      const r = await addOperation({
        site: "exports",
        op: "table",
        trigger: { url: `${fx.url}/files/export?of={of}` },
        examples: [{ of: "alpha-one" }, { of: "bravo-two" }],
        response: { format: "file", accept: ["text/csv"] },
      });
      assert.match(r.operation.request.url, /table\.csv/);
      for (const id of r.captures) assert.doesNotMatch(JSON.stringify(loadCapture(id)), /FILE-MARK/);
    });

    test("learn_site learns one, answers its name and type, and never shares it", async () => {
      const r = await learnSite(
        {
          site: "learned",
          op: "bySite",
          trigger: `${fx.url}/files/page?doc={doc}`,
          args: { doc: "alpha-one" },
          args2: { doc: "bravo-two" },
          args3: { doc: "charlie-3" },
          responseFile: true,
        },
        fast,
      );
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.deepEqual(r.data, { name: "alpha-one.pdf", type: "application/pdf" });
      assert.equal(r.proof?.holdout.ok, true);
      assert.equal(r.shared?.shared, false);
      assert.match(r.shared?.reason ?? "", /a file/);
      assert.match(r.next ?? "", /--files-dir/);
      const none = await learnSite(
        {
          site: "learned",
          op: "none",
          trigger: `${fx.url}/scoped?q={q}`,
          args: { q: "alice" },
          args2: { q: "bobby" },
          args3: { q: "carol" },
          responseFile: true,
        },
        fast,
      );
      assert.match(none.error ?? "", /no captured request that carries the example values was answered with a file/);
      assert.equal(none.captures?.length, 2, "the pair a second try needs");
    });
  });

  test("no capture of those runs, and nothing else kept, holds the bytes", () => nowhere(FILE_BYTES("alpha-one")));
});
