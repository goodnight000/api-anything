/**
 * `npm run build`, after tsc has written the declarations: dist/'s JavaScript, bundled with the packages
 * it uses. Node spends most of a short command finding, reading and compiling files, and one call loaded
 * 261 of them (docs/PERFORMANCE-AUDIT.md). Nothing is minified, so a stack trace still names our functions.
 *
 * The bundled packages stay in `dependencies`: the declarations name their types, Bun runs src/ (the
 * `bun` export of ./host), and `npm audit` sees them.
 */
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const ROOT = dirname(fileURLToPath(import.meta.url));
const DIST = join(ROOT, "dist");

/**
 * Every module loaded with `import("./x.js")` is an entry too, so its file keeps its name between
 * versions: npx and `npm install -g` replace the package under a server that is still running, and what
 * that server has not loaded yet must still be there when it asks.
 */
const lazy = readdirSync(join(ROOT, "src")).flatMap((file) =>
  [...readFileSync(join(ROOT, "src", file), "utf8").matchAll(/\bimport\("\.\/([\w-]+)\.(c?)js"\)/g)].map(
    ([, name, c]) => `src/${name}.${c}ts`,
  ),
);

/** Two lines of the MCP SDK's server that a bundle needs another way. */
const SDK = {
  // It makes an ajv instance as it starts, for the forms a client fills in (elicitation). This makes it when
  // the first form is checked, and until then ajv's files are not run either.
  "server/index.js": [
    "import { AjvJsonSchemaValidator } from '../validation/ajv-provider.js';",
    `class AjvJsonSchemaValidator {
  getValidator(schema) {
    this.ajv ??= new (require("../validation/ajv-provider.js").AjvJsonSchemaValidator)();
    return this.ajv.getValidator(schema);
  }
}`,
  ],
  // A tool that a caller of `createServer` adds throws the error class of its own copy of the SDK, not ours.
  "server/mcp.js": ["if (error instanceof McpError) {", 'if (error?.name === "McpError") {'],
};
const sdk = {
  name: "sdk",
  setup(b) {
    b.onLoad(
      { filter: /@modelcontextprotocol[\\/]sdk[\\/]dist[\\/]esm[\\/]server[\\/](index|mcp)\.js$/ },
      ({ path }) => {
        const [was, is] = SDK[`server/${basename(path)}`];
        const source = readFileSync(path, "utf8");
        if (source.split(was).length !== 2) throw new Error(`${path} is no longer what build.mjs expects: ${was}`);
        return { contents: source.replace(was, () => is), loader: "js" };
      },
    );
  },
};

const { metafile } = await build({
  absWorkingDir: ROOT,
  // a program's thread is started from its file (program.ts)
  entryPoints: [...new Set(["src/cli.ts", "src/index.ts", "src/host.ts", "src/program-worker.ts", ...lazy])],
  outdir: DIST,
  bundle: true,
  splitting: true,
  format: "esm",
  platform: "node",
  target: "node22.13",
  // tldts names its ES modules only here; its CommonJS build cannot be trimmed
  mainFields: ["module", "main"],
  // Loaded from node_modules when first needed: playwright-core finds its own files by path, and the HTML
  // parser is a quarter megabyte that a call which reads JSON would only skim over. QuickJS finds its
  // WebAssembly beside its own code.
  external: ["playwright-core", "node-html-parser", "quickjs-emscripten-core", "@jitl/quickjs-wasmfile-release-sync"],
  plugins: [sdk],
  // an ES module has no `require`, and the CommonJS packages in here load Node's modules with it
  banner: {
    js: 'import { createRequire as bundleRequire } from "node:module";\nconst require = bundleRequire(import.meta.url);',
  },
  legalComments: "none", // dist/LICENSES.txt has them whole
  logLevel: "warning",
  metafile: true,
});

// The last build's files go only now: a chunk's name is its content's hash, and dist/ may be in use meanwhile.
const written = new Set(Object.keys(metafile.outputs).map((path) => basename(path)));
for (const file of readdirSync(DIST))
  if (!written.has(file) && !/\.d\.c?ts$/.test(file)) rmSync(join(DIST, file), { recursive: true });

/**
 * Every licence that covers a bundled file: its package's, wherever npm put that package, and any beside the
 * file or above it inside the package (undici's fetch has another author's).
 */
const licences = new Map();
for (const [path, { bytesInOutput }] of Object.values(metafile.outputs).flatMap((o) => Object.entries(o.inputs))) {
  const root = /^.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(path)?.[0];
  if (!root || !bytesInOutput) continue;
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    const file = readdirSync(join(ROOT, dir)).find((f) => /^licen[cs]e/i.test(f));
    if (file && !licences.has(dir)) {
      const { name, version, license } = JSON.parse(readFileSync(join(ROOT, root, "package.json"), "utf8"));
      const part = dir === root ? "" : `, ${dir.slice(root.length + 1)}`;
      const text = readFileSync(join(ROOT, dir, file), "utf8").trim();
      licences.set(dir, `${name} ${version}${part} (${license})\n\n${text}\n`);
    }
    if (dir !== root) continue;
    if (!licences.has(root)) throw new Error(`${root} is bundled and has no licence file`);
    break;
  }
}
writeFileSync(
  join(DIST, "LICENSES.txt"),
  `dist/ contains code from these packages, each under its own licence.\n\n${[...new Set(licences.values())].sort().join(`\n${"-".repeat(80)}\n\n`)}`,
);
