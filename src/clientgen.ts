/**
 * `api-anything client <site> --lang ts`: a typed TypeScript module for a site's read operations,
 * from its spec. The module declares the types and leaves sending to api-anything's `call()`, so the
 * tier ladder, healing and the classifier still apply, and the session stays out of the file.
 *
 * The same site name and read contracts (including descriptions) always produce the same bytes.
 */
import { describeOperation, type OperationDescription } from "./describe.js";
import type { Site } from "./spec.js";

const PARAM_TYPES: Record<string, string> = {
  string: "string",
  number: "number",
  boolean: "boolean",
  object: "Record<string, unknown>",
  array: "unknown[]",
};
const FIELD_TYPES: Record<string, string> = {
  string: "string",
  number: "number",
  integer: "number",
  boolean: "boolean",
  array: "unknown[]",
  object: "Record<string, unknown>",
};
// names the module itself defines or imports, or that a strict-mode binding may not use
const RESERVED = new Set([
  "SITE",
  "ClientResult",
  "CallOptions",
  "CallResult",
  "call",
  "_args",
  "values",
  "options",
  "args",
  // ECMAScript and strict-mode reserved words
  "arguments",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "eval",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "package",
  "private",
  "protected",
  "public",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
  // TypeScript's own keywords and primitive type names
  "abstract",
  "accessor",
  "any",
  "as",
  "asserts",
  "async",
  "bigint",
  "boolean",
  "constructor",
  "declare",
  "get",
  "global",
  "infer",
  "intrinsic",
  "is",
  "keyof",
  "module",
  "namespace",
  "never",
  "number",
  "object",
  "of",
  "out",
  "override",
  "readonly",
  "require",
  "satisfies",
  "set",
  "string",
  "symbol",
  "type",
  "undefined",
  "unique",
  "unknown",
  "using",
]);
// A module namespace with a callable then export is assimilated by dynamic import.
const RESERVED_EXPORTS = new Set([...RESERVED, "then"]);
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function words(name: string): string[] {
  const spaced = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  return spaced.split(/[^A-Za-z0-9]+/).filter(Boolean);
}
const lower = (word: string) => word[0]!.toLowerCase() + word.slice(1).toLowerCase();
const upper = (word: string) => word[0]!.toUpperCase() + word.slice(1).toLowerCase();
/** `get-user` -> `getUser`; a name with no ASCII letter becomes `op`. */
function camel(name: string): string {
  const parts = words(name).map((w, i) => (i ? upper(w) : lower(w)));
  const out = parts.join("") || "op";
  return /^[A-Za-z_$]/.test(out) ? out : `_${out}`;
}
function pascal(name: string): string {
  const out = words(name).map(upper).join("") || "Op";
  return /^[A-Za-z_$]/.test(out) ? out : `_${out}`;
}
function unique(name: string, taken: Set<string>, reserved = RESERVED): string {
  let candidate = reserved.has(name) ? `${name}_` : name;
  for (let n = 2; taken.has(candidate); n++) candidate = `${name}_${n}`;
  taken.add(candidate);
  return candidate;
}
/** One line of site text made safe inside a block comment. */
function text(value: unknown): string {
  return String(value)
    .replace(/[\r\n]+/g, " ")
    .replace(/\*\//g, "*\\/")
    .replace(/\s+/g, " ")
    .trim();
}
function key(name: string): string {
  return IDENTIFIER.test(name) && !RESERVED.has(name) ? name : JSON.stringify(name);
}
function literal(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return "unknown";
}
function paramType(prop: Record<string, unknown>): string {
  const values = prop.enum;
  if (Array.isArray(values) && values.length && values.every((v) => ["string", "number", "boolean"].includes(typeof v)))
    return values.map(literal).join(" | ");
  return PARAM_TYPES[String(prop.type)] ?? "unknown";
}
function fieldType(type: unknown): string {
  return typeof type === "string" && Object.hasOwn(FIELD_TYPES, type) ? FIELD_TYPES[type]! : "unknown";
}

/** The data annotation and, when its fields are known, the interface that declares them. */
function dataType(d: OperationDescription, name: string): { type: string; lines: string[] } {
  const cardinality = d.output.cardinality;
  const entries = Object.entries(d.output.fields);
  if (cardinality === "unknown" || !entries.length)
    return { type: cardinality === "list" ? "unknown[]" : "unknown", lines: [] };
  const lines = [`export interface ${name} {`];
  for (const [field, hint] of entries) lines.push(`  ${key(field)}?: ${fieldType(hint.type)};`);
  lines.push("}");
  return { type: cardinality === "list" ? `${name}[]` : name, lines };
}

/** The `Args` interface's lines, and the object expression that maps its keys back to the op's. */
function argsType(name: string, props: [string, Record<string, unknown>][], required: Set<string>) {
  const taken = new Set<string>(["values", "options"]);
  const params = props.map(([original, prop]) => {
    const param = unique(camel(original), taken);
    const optional = !required.has(original) || prop.default !== undefined;
    return { original, param, prop, optional };
  });
  const lines = [`export interface ${name} {`];
  const doc: string[] = [];
  for (const { original, param, prop, optional } of params) {
    const about = [
      prop.description ? text(prop.description) : "",
      prop.hint ? `Hint: ${text(prop.hint)}` : "",
      prop.pattern ? `Pattern: ${text(prop.pattern)}` : "",
      typeof prop.minimum === "number" ? `Minimum ${prop.minimum}.` : "",
      typeof prop.maximum === "number" ? `Maximum ${prop.maximum}.` : "",
      prop.default !== undefined ? `Default ${text(JSON.stringify(prop.default))}.` : "",
    ].filter(Boolean);
    lines.push(`  ${key(param)}${optional ? "?" : ""}: ${paramType(prop)};`);
    doc.push(`${param === original ? param : `${param} (${text(original)})`}: ${about.join(" ")}`.trimEnd());
  }
  lines.push("}");
  const mapping = params.map(
    ({ original, param }) => `    ${original === "__proto__" ? '["__proto__"]' : key(original)}: values.${param},`,
  );
  return {
    lines,
    doc,
    params,
    object: `_args({\n${mapping.join("\n")}\n  })`,
  };
}

/**
 * The module's source for a site's read operations. An op without args still takes the call options;
 * one whose args are all optional takes a defaulted args object.
 */
export function generateClient(site: Site): string {
  const reads = site.operations
    .filter((o) => o.readOnly)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (!reads.length) throw new Error(`${site.name} has no read operations to export`);
  const writes = site.operations.length - reads.length;

  const takenFunctions = new Set<string>();
  const takenTypes = new Set<string>();
  const blocks: string[][] = [];
  for (const operation of reads) {
    const d = describeOperation(site, operation.name);
    const fn = unique(camel(operation.name), takenFunctions, RESERVED_EXPORTS);
    const argsName = unique(`${pascal(operation.name)}Args`, takenTypes);
    const dataName = unique(
      `${pascal(operation.name)}${d.output.cardinality === "list" ? "Item" : "Data"}`,
      takenTypes,
    );
    const data = dataType(d, dataName);
    const schema = d.params as { properties?: Record<string, Record<string, unknown>>; required?: string[] };
    const props = Object.entries(schema.properties ?? {});
    const required = new Set(schema.required ?? []);
    const args = props.length ? argsType(argsName, props, required) : undefined;
    const result = `ClientResult<${data.type}, Options>`;

    const doc = [`/**`, ` * ${text(d.description ?? `${operation.name} on ${site.name}.`)}`];
    if (fn !== operation.name) doc.push(" *", ` * Operation \`${text(operation.name)}\`.`);
    if (args?.doc.length) {
      doc.push(" *", " * Args:");
      for (const line of args.doc) doc.push(` *   ${line}`);
    }
    doc.push(" */");

    const lines = [...doc];
    lines.push(`export async function ${fn}<Options extends CallOptions = Record<never, never>>(`);
    if (args) lines.push(`  values: ${argsName}${args.params.every((p) => p.optional) ? " = {}" : ""},`);
    lines.push("  options?: Options,", `): Promise<${result}> {`);
    lines.push(
      `  return call(SITE, ${JSON.stringify(operation.name)}, ${args?.object ?? "{}"}, { ...options, allowWrites: false }) as Promise<${result}>;`,
    );
    lines.push("}");
    blocks.push([...data.lines, ...(data.lines.length ? [""] : []), ...(args ? [...args.lines, ""] : []), ...lines]);
  }

  const header = [
    "/**",
    ` * Typed functions for the ${text(site.name)} site's read operations.`,
    " *",
    ` * Generated by \`api-anything client ${text(site.name)} --lang ts\` from the site's spec: regenerate it`,
    " * rather than editing it. Each function calls its operation through api-anything's `call()`, so",
    " * its tiers, repairs and failure classes still apply. No credential is in this file: api-anything",
    " * keeps the session.",
  ];
  if (writes) header.push(" *", " * Writes are left out; call one with `allowWrites` yourself.");
  header.push(" */");
  const out = [
    ...header,
    "",
    'import { call, type CallOptions, type CallResult } from "api-anything";',
    "",
    `export const SITE = ${JSON.stringify(site.name)};`,
    "",
    "// A per-call field projection can rename fields, so the spec's field hints no longer apply.",
    'type DataForView<T, View> = View extends CallOptions["view"]',
    '  ? "fields" extends keyof View ? View["fields"] extends undefined ? T : unknown : T',
    "  : never;",
    "type DataForOptions<T, Options> = Options extends CallOptions",
    '  ? "view" extends keyof Options ? DataForView<T, Options["view"]> : T',
    "  : never;",
    'export type ClientResult<T, Options extends CallOptions = Record<never, never>> = Omit<CallResult, "data"> & {',
    "  data?: DataForOptions<T, Options>;",
    "};",
  ];
  if (reads.some((op) => op.params.length))
    out.push(
      "",
      "function _args(values: Record<string, unknown>): Record<string, unknown> {",
      "  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));",
      "}",
    );
  for (const block of blocks) out.push("", ...block);
  return `${out.join("\n").replace(/[ \t]+$/gm, "")}\n`;
}
