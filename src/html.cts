/**
 * node-html-parser, loaded by the first page a process parses: with its selector engine and entity tables
 * it is a quarter megabyte, and most calls read JSON. `require` keeps `parseHtml` synchronous, and in a
 * CommonJS file every bundler (esbuild, Bun, wrangler) can follow it.
 */
type Parser = typeof import("node-html-parser");

let parser: Parser | undefined;
const loadHtml = () => {
  parser ??= require("node-html-parser") as Parser;
};
/** Set by a time limit (deadline.ts): a load it stopped halfway would stay half loaded for the life of the process. */
const hold = { on: false, wanted: false };

const parseHtml = (...page: Parameters<Parser["parse"]>) => {
  if (!parser && hold.on) {
    hold.wanted = true;
    throw new Error("the HTML parser is not loaded yet");
  }
  loadHtml();
  return parser!.parse(...page);
};

export = { parseHtml, loadHtml, hold };
