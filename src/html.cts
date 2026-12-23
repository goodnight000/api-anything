/**
 * node-html-parser, loaded by the first page a process parses: with its selector engine and entity tables
 * it is a quarter megabyte, and most calls read JSON. `require` keeps `parseHtml` synchronous, and in a
 * CommonJS file every bundler (esbuild, Bun, wrangler) can follow it.
 */
type Parser = typeof import("node-html-parser");

const parseHtml = (...page: Parameters<Parser["parse"]>) => (require("node-html-parser") as Parser).parse(...page);

export = { parseHtml };
