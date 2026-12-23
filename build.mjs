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

/**
 * The MCP SDK's server makes an ajv instance as it starts, for the forms a client fills in (elicitation).
 * This makes it when the first form is checked, and until then ajv's files are not run either.
 */
const lazyAjv = {
  name: "lazy-ajv",
  setup(b) {
    b.onLoad({ filter: /@modelcontextprotocol[\\/]sdk[\\/]dist[\\/]esm[\\/]server[\\/]index\.js$/ }, ({ path }) => {
      const eager = "import { AjvJsonSchemaValidator } from '../validation/ajv-provider.js';";
      const source = readFileSync(path, "utf8");
      if (!source.includes(eager)) throw new Error(`${path} no longer imports ajv as build.mjs expects`);
      const onUse = `class AjvJsonSchemaValidator {
  getValidator(schema) {
    this.ajv ??= new (require("../validation/ajv-provider.js").AjvJsonSchemaValidator)();
    return this.ajv.getValidator(schema);
  }
}`;
      return { contents: source.replace(eager, onUse), loader: "js" };
    });
  },
};

const { metafile } = await build({
  absWorkingDir: ROOT,
  entryPoints: [...new Set(["src/cli.ts", "src/index.ts", "src/host.ts", ...lazy])],
  outdir: DIST,
  bundle: true,
  splitting: true,
  format: "esm",
  platform: "node",
  target: "node22.13",
  // tldts names its ES modules only here; its CommonJS build cannot be trimmed
  mainFields: ["module", "main"],
  // Loaded from node_modules when first needed: playwright-core finds its own files by path, and the HTML
  // parser is a quarter megabyte that a call which reads JSON would only skim over.
  external: ["playwright-core", "node-html-parser"],
  plugins: [lazyAjv],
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

const bundled = new Set(
  Object.values(metafile.outputs)
    .flatMap((o) => Object.entries(o.inputs))
    .flatMap(([path, { bytesInOutput }]) =>
      bytesInOutput ? (/.*node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(path)?.[1] ?? []) : [],
    ),
);
const licences = [...bundled].sort().map((name) => {
  const dir = join(ROOT, "node_modules", name);
  const { version, license } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const file = readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  if (!file) throw new Error(`${name} is bundled and has no licence file`);
  return `${name} ${version} (${license})\n\n${readFileSync(join(dir, file), "utf8").trim()}\n`;
});
writeFileSync(
  join(DIST, "LICENSES.txt"),
  `dist/ contains code from these packages, each under its own licence.\n\n${licences.join(`\n${"-".repeat(80)}\n\n`)}`,
);
