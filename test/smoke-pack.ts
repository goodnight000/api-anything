/**
 * `npm run smoke:pack`: pack the package, install the tarball into a fresh directory outside the
 * checkout, and run the installed CLI and library offline. It proves what a user installs works:
 * `dist`, `sites` and `skills` ship, and the declared dependencies are enough without the repo's
 * dev ones. The install fetches those dependencies, so CI runs this and `npm test` does not;
 * test/pack.test.ts checks the packed file list offline.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SKILL = "skills/api-anything/SKILL.md";

/** The bundled site names, from the checkout's `sites/`. */
export const bundledSites = () =>
  readdirSync(join(ROOT, "sites"))
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -5));

/** What a packed file list lacks that an install needs, or ships that it must not. */
export function packProblems(files: string[]): string[] {
  const has = new Set(files);
  // setup copies the skill folder whole: SKILL.md links into references/
  const skill = readdirSync(join(ROOT, "skills", "api-anything"), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(ROOT.length).split("\\").join("/"));
  const need = [
    "package.json",
    "dist/cli.js",
    "dist/index.js",
    "dist/index.d.ts",
    "dist/host.js",
    "dist/host.d.ts",
    // loaded after the start, by these names (build.mjs)
    "dist/cli-main.js",
    "dist/mcp.js",
    "dist/undici.js",
    "dist/LICENSES.txt",
    "src/host.ts",
    "src/execute.ts",
    SKILL,
    ...skill,
  ];
  return [
    ...need.filter((f) => !has.has(f)).map((f) => `missing ${f}`),
    ...bundledSites()
      .filter((s) => !has.has(`sites/${s}.json`))
      .map((s) => `missing sites/${s}.json`),
    ...files.filter((f) => /^(test|bench)\//.test(f)).map((f) => `ships ${f}`),
  ];
}

const run = (cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env) =>
  execFileSync(cmd, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

const npm = (args: string[], cwd: string) =>
  process.env.npm_execpath ? run(process.execPath, [process.env.npm_execpath, ...args], cwd) : run("npm", args, cwd);

const cliCommand = (cli: string, args: string[]): [string, string[]] =>
  process.platform === "win32" ? [process.execPath, [cli, ...args]] : [cli, args];

/**
 * The installed `serve` starts, answers its health check, its OpenAPI document and a call of a site on this
 * machine (which loads the HTTP client), and stops on SIGTERM.
 */
async function smokeServe(cli: string, cwd: string, env: NodeJS.ProcessEnv & { API_ANYTHING_HOME: string }) {
  const own: NodeJS.ProcessEnv = { ...env, API_ANYTHING_PLAINTEXT: "1", API_ANYTHING_LOCAL_ONLY: "1" };
  delete own.API_ANYTHING_TOKEN; // the token file is what this checks
  const site = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" });
    res.end(gzipSync('{"n":7}'));
  });
  await once(site.listen(0, "127.0.0.1"), "listening");
  const baseUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  mkdirSync(join(env.API_ANYTHING_HOME, "sites"), { recursive: true });
  const operation = {
    name: "n",
    readOnly: true,
    request: { method: "GET", url: `${baseUrl}/n` },
    trigger: { url: baseUrl },
  };
  writeFileSync(
    join(env.API_ANYTHING_HOME, "sites", "smoke.json"),
    JSON.stringify({ name: "smoke", baseUrl, operations: [operation] }),
  );
  const child = spawn(...cliCommand(cli, ["serve", "--port", "0", "--no-learn"]), {
    cwd,
    env: own,
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [line] = (await once(createInterface({ input: child.stdout! }), "line")) as [string];
    const { url, tokenFile } = JSON.parse(line) as { url: string; tokenFile: string };
    assert.equal(((await (await fetch(`${url}/v1/health`)).json()) as { ok: boolean }).ok, true, "serve's health");
    const token = readFileSync(tokenFile, "utf8").trim();
    const doc = (await (
      await fetch(`${url}/openapi.json`, { headers: { authorization: `Bearer ${token}` } })
    ).json()) as {
      openapi: string;
    };
    assert.equal(doc.openapi, "3.1.0", "serve's OpenAPI document");
    const called = await fetch(`${url}/v1/call/smoke/n`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: "{}",
    });
    assert.deepEqual(((await called.json()) as { data: unknown }).data, { n: 7 }, "serve's call of a site");
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    const [code, signal] = await exited;
    if (process.platform === "win32") assert.equal(signal, "SIGTERM", "serve was terminated");
    else assert.equal(code, 0, "serve stops on SIGTERM");
  } finally {
    child.kill("SIGKILL");
    site.close();
  }
}

async function smoke(): Promise<void> {
  // A user's folder can hold a space, a `~` (a short Windows name) and a letter that is not ASCII, and import.meta.url
  // spells all three in another way than the path does.
  const tmp = mkdtempSync(join(tmpdir(), "aa pack~\u00e9-"));
  try {
    // built first: a lifecycle script's output would land in the JSON pack prints
    npm(["run", "build"], ROOT);
    const [packed] = JSON.parse(npm(["pack", "--json", "--ignore-scripts", "--pack-destination", tmp], ROOT)) as {
      filename: string;
      files: { path: string }[];
    }[];
    assert.deepEqual(packProblems(packed!.files.map((f) => f.path)), [], "the packed file list");
    const app = join(tmp, "app");
    mkdirSync(app);
    writeFileSync(join(app, "package.json"), JSON.stringify({ name: "aa-pack-smoke", private: true, type: "module" }));
    npm(
      ["install", "--prefer-offline", "--no-audit", "--no-fund", "--ignore-scripts", join(tmp, packed!.filename)],
      app,
    );

    // a fresh home: the bundled specs and nothing of this machine's
    const env = { ...process.env, API_ANYTHING_HOME: join(tmp, "home") };
    const cli =
      process.platform === "win32"
        ? join(app, "node_modules", "api-anything", "dist", "cli.js")
        : join(app, "node_modules", ".bin", "api-anything");
    const sites = JSON.parse(run(...cliCommand(cli, ["sites"]), app, env)) as { name: string; source: string }[];
    assert.deepEqual(sites.map((s) => s.name).sort(), bundledSites().sort(), "sites lists every bundled spec");
    assert.ok(
      sites.every((s) => s.source === "bundled"),
      "every site comes from the package",
    );
    const ops = JSON.parse(run(...cliCommand(cli, ["ops", "hacker-news"]), app, env)) as {
      operations: { name: string }[];
    };
    assert.ok(ops.operations.length > 0, "ops reads a bundled spec");
    const lib = run(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'const m = await import("api-anything"); console.log(typeof m.call, typeof m.createServer().connect)',
      ],
      app,
      env,
    );
    assert.equal(lib.trim(), "function function", "the library entry loads, and the MCP server from it");
    // the installed package finds its own skill folder, and copies it to the user's
    const user = join(tmp, "user");
    mkdirSync(user);
    const asUser = { ...env, HOME: user, USERPROFILE: user };
    run(...cliCommand(cli, ["setup", "--agents", "cursor", "--no-share", "--local-only"]), app, asUser);
    const skill = join(user, ".agents", "skills", "api-anything", "SKILL.md");
    assert.equal(readFileSync(skill, "utf8"), readFileSync(join(ROOT, SKILL), "utf8"), "setup installs the skill");
    await smokeServe(cli, app, env);
    console.log(
      `${packed!.filename}: ${packed!.files.length} files, ${sites.length} sites, CLI, library and serve run`,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await smoke();
