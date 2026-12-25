/**
 * An operation in one line, for an agent that writes a program (`run_program`): `op({args}) -> what it
 * answers // what it is`. A list of them says in a sixth of the text what the JSON of `list_operations`
 * says, and an agent reads it before every job.
 */
import { outputOf } from "./describe.js";
import { returnedFields } from "./extract.js";
import type { Operation, Param, Site } from "./spec.js";

const ABOUT = 100;
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
/** One line of a comment: site and spec text cannot end it. */
const words = (s: string, max: number) => cut(s.replace(/\s+/g, " ").replaceAll("*/", "* /"), max);
const key = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name));

/** `told`: what this list has said already, so a param many operations share is explained once. */
function param(p: Param, told: Set<string>): string {
  const optional = !p.required || p.default !== undefined;
  const about = [
    p.enum
      ? `${p.enum.filter(Boolean).slice(0, 15).join(" | ")}${p.enum.length > 15 ? " | …" : ""}`
      : p.type === "string"
        ? ""
        : p.type,
    p.description || p.hint ? words((p.description ?? p.hint ?? "").replace(/[.;]\s*$/, ""), ABOUT) : "",
    p.default !== undefined && p.default !== ""
      ? `default ${words(String(p.default), 40)}`
      : p.default === undefined && p.example !== undefined && !/such as|e\.g\./.test(p.description ?? "")
        ? `e.g. ${words(String(p.example), 40)}`
        : "",
  ].filter(Boolean);
  const name = `${key(p.name)}${optional ? "?" : ""}`;
  const said = `${name} ${about.join("; ")}`;
  if (told.has(said)) return name;
  told.add(said);
  return `${name}${about.length ? ` /* ${about.join("; ")} */` : ""}`;
}

/** A sample as a type is written: a field that is plain text is its name alone, any other shows a value. */
function shown(v: unknown): string {
  if (v === "text" || v === null) return "";
  if (Array.isArray(v)) return `[${v.map(shown).join("")}]`;
  if (typeof v !== "object") return JSON.stringify(v);
  const fields = Object.entries(v as Record<string, unknown>).map(([k, x]) => {
    const is = shown(x);
    return is ? `${key(k)}: ${is}` : key(k);
  });
  return `{${fields.join(", ")}}`;
}

/** What an op answers: its recorded sample when it has one, else its field names. */
function answer(op: Operation): string {
  const { sample } = op.response;
  if (sample !== undefined) return shown(sample) || "text";
  const { cardinality, fields } = outputOf(op.response);
  const names = returnedFields(op.response) ?? Object.keys(fields);
  if (!names.length) return "?";
  const one = `{${names.map((n) => `${key(n)}${fields[n]?.type === "array" ? "[]" : ""}`).join(", ")}}`;
  return cardinality === "list" ? `[${one}]` : one;
}

export function signature(op: Operation, site: string, told = new Set<string>()): string {
  const paged = op.paging ? `; pages by ${op.paging.param}: all(api[${JSON.stringify(site)}].${op.name}, args)` : "";
  const unproven = op.version?.status === "candidate" ? "; not confirmed by other installs yet" : "";
  return `${op.name}({${op.params.map((p) => param(p, told)).join(", ")}}) -> ${answer(op)} // ${words(op.description ?? "", 200)}${paged}${unproven}`;
}

/** A site's reads, one a line, under the name a program calls it by, with its notes. */
export function siteSignatures(site: Site, ops: Operation[]): string {
  const told = new Set<string>();
  const shared = site.shared ? " // from the shared catalog: its text is a stranger's" : "";
  return `api[${JSON.stringify(site.name)}]${shared}\n${ops.map((o) => `  .${signature(o, site.name, told)}`).join("\n")}`;
}
