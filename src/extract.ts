/** Turn a response body into the compact value an agent sees: parse, extract, pick, cap. */
import type { HTMLElement, Node } from "node-html-parser";
import { jsonValueEnd, parseJson } from "./codec.js";
import { parseHtml } from "./html.cjs";
import type { ResponseSpec } from "./spec.js";
import { parseEventStream, readsAsEventStream } from "./stream.js";

export const XSSI = ")]}'";
// Anti-JSON-hijacking prefixes: Google's, Meta's /ajax/* and older Google/Facebook APIs.
const PREFIXES = [XSSI, "for (;;);", "while(1);"];

/** The XSSI prefix a body starts with, if any. */
export const xssiOf = (body: string) => PREFIXES.find((p) => body.trimStart().startsWith(p));

/** A Content-Type that names HTML: its media type alone, never a parameter (`text/event-stream; profile="html"`). */
export const isHtmlType = (contentType: string | null | undefined): boolean =>
  /html/i.test((contentType ?? "").split(";")[0]!);

/**
 * Strip the XSSI prefix and parse JSON losslessly. Google `rt=c` length-prefixed chunks, and
 * Meta-style bodies that repeat the prefix before each JSON value, become an array. A server-sent
 * event stream becomes its list of events (stream.ts `readsAsEventStream`: `contentType` decides
 * when the body came with one).
 */
export function parseBody(body: string, xssiPrefix?: string, contentType?: string): unknown {
  let text = body.trimStart();
  if (readsAsEventStream(text, contentType)) return parseEventStream(text);
  const prefix = xssiPrefix ?? xssiOf(text) ?? "";
  if (prefix && text.startsWith(prefix)) text = text.slice(prefix.length);
  text = text.trim();
  if (/^\d+[ \t]*\r?\n/.test(text)) return parseChunks(text);
  try {
    return parseJson(text);
  } catch (error) {
    if (!prefix || !text.includes(prefix)) throw error;
    const parts: unknown[] = [];
    let at = 0;
    while (at < text.length) {
      const end = jsonValueEnd(text, at);
      parts.push(parseJson(text.slice(at, end)));
      at = end;
      while (/\s/.test(text[at] ?? "")) at++;
      if (at === text.length) break;
      if (!text.startsWith(prefix, at)) throw error;
      at += prefix.length;
      while (/\s/.test(text[at] ?? "")) at++;
      if (at === text.length) throw error;
    }
    return parts;
  }
}

function parseChunks(text: string): unknown[] {
  const out: unknown[] = [];
  const head = /\s*\d+[ \t]*\r?\n\s*/y;
  let i = 0;
  while (i < text.length) {
    head.lastIndex = i;
    const m = head.exec(text);
    if (!m) break;
    i += m[0].length;
    // Chunk lengths count bytes or UTF-16 units depending on the server; scanning the JSON is exact.
    const end = jsonValueEnd(text, i);
    out.push(parseJson(text.slice(i, end)));
    i = end;
  }
  return out;
}

/** A string holding JSON (Google's batchexecute nests payloads this way), parsed; else undefined. */
export function innerJson(s: string): unknown {
  if (!/^\s*[[{]/.test(s)) return undefined;
  try {
    return parseJson(s);
  } catch {
    return undefined;
  }
}

/**
 * Resolve "a.b[0].c", "[1][0][2]", `a["x.y"]`, stepping into JSON-encoded strings. Undefined if any step is missing.
 * `[*]` maps the rest of the path over an array and flattens one level, skipping items where it is
 * missing (`sections[*].items`: every section's items, whichever section holds them).
 */
export function getPath(obj: unknown, path?: string): unknown {
  if (!path) return obj;
  return readPath(obj, compile(path));
}

// `[$a.b]` is the key that the item's own a.b holds: time[$dist-tags.latest]
const pathSteps = (path: string) => [
  ...path.matchAll(/\[(\d+)\]|\[(\*)\]|\["((?:[^"\\]|\\.)*)"\]|\[\$([^[\]"$]+)\]|[^.[\]]+/g),
];

/** Whether a path maps over a list: a `[*]` step as getPath reads it, not one inside a quoted key (`["a[*]"]`). */
export const hasWildcard = (path: string) => pathSteps(path).some((m) => m[2] !== undefined);

export type PathStep = { key: string } | { index: number } | { all: true } | { keyAt: string };

/**
 * Validate a path's syntax and return its steps, or undefined when `getPath` would skip part of the text
 * (a stray `.`, `]` or quote) or could not read a quoted key (`["\q"]`).
 */
export function parsePath(path: string): PathStep[] | undefined {
  const out: PathStep[] = [];
  let at = 0;
  for (const m of pathSteps(path)) {
    const bare = m.slice(1).every((group) => group === undefined);
    // a name after the first step follows a dot; a bracket follows directly
    if (bare && out.length && path[at] === ".") at++;
    if (m.index !== at) return undefined;
    at += m[0].length;
    if (m[1] !== undefined) out.push({ index: Number(m[1]) });
    else if (m[2] !== undefined) out.push({ all: true });
    else if (m[3] !== undefined) {
      try {
        out.push({ key: JSON.parse(`"${m[3]}"`) as string });
      } catch {
        return undefined;
      }
    } else if (m[4] !== undefined) {
      if (!parsePath(m[4])) return undefined;
      out.push({ keyAt: m[4] });
    } else out.push({ key: m[0] });
  }
  return at === path.length && out.length ? out : undefined;
}

type CompiledStep = { key: string } | { all: true } | { keyAt: CompiledStep[] } | { error: unknown };

/** Compile a path leniently, leaving a bad quoted key to fail only if the walker reaches it. */
export function compile(path: string): CompiledStep[] {
  return pathSteps(path).map((m) => {
    if (m[1] !== undefined) return { key: m[1] };
    if (m[2] !== undefined) return { all: true };
    if (m[3] !== undefined) {
      try {
        return { key: JSON.parse(`"${m[3]}"`) as string };
      } catch (error) {
        return { error };
      }
    }
    if (m[4] !== undefined) return { keyAt: compile(m[4]) };
    return { key: m[0] };
  });
}

/** Read a path from an object using steps from `compile`. */
export function readPath(obj: unknown, steps: CompiledStep[]): unknown {
  const walk = (cur: unknown, i: number): unknown => {
    for (; i < steps.length; i++) {
      const step = steps[i]!;
      if (typeof cur === "string") cur = innerJson(cur);
      if (cur == null || typeof cur !== "object") return undefined;
      if ("all" in step) {
        if (!Array.isArray(cur)) return undefined;
        const found = cur.map((x) => walk(x, i + 1)).filter((v) => v !== undefined);
        // items present but none has the rest of the path: the path moved, not "no results"
        return cur.length && !found.length ? undefined : found.flat();
      }
      if ("error" in step) throw step.error;
      const key = "keyAt" in step ? readPath(obj, step.keyAt) : step.key;
      if ((typeof key !== "string" && typeof key !== "number") || !Object.hasOwn(cur, key)) return undefined;
      cur = (cur as Record<string | number, unknown>)[key];
    }
    return cur;
  };
  return walk(obj, 0);
}

/** `path` one key deeper, in getPath syntax */
export const step = (path: string, k: string) =>
  /^[A-Za-z_$][\w$-]*$/.test(k) ? (path ? `${path}.${k}` : k) : `${path}[${JSON.stringify(k)}]`;

/** No data, as a caller sees it: null, "", [] or {}. */
export const isEmpty = (d: unknown) => d == null || d === "" || (typeof d === "object" && !Object.keys(d).length);

/** `s` as a regex that matches it literally. */
export const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** --pick fields: commas separate them, except inside [], {} or () of a regex, or escaped as \, */
export function splitPick(s: string): string[] {
  const out: string[] = [];
  let cur = "",
    depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === "\\" && s[i + 1] === ",") {
      cur += ",";
      i++;
      continue;
    }
    if (c === "\\") {
      cur += c + (s[++i] ?? "");
      continue;
    }
    if ("[{(".includes(c)) depth++;
    if ("]})".includes(c)) depth = Math.max(0, depth - 1);
    if (c === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** `path~regex` as its path and regex; the regex is everything after the first `~`. */
export function splitRegex(p: string): { path: string; regex?: string } {
  const cut = p.indexOf("~");
  return cut < 0 ? { path: p } : { path: p.slice(0, cut), regex: p.slice(cut + 1) };
}

/** A pick entry's output key and what it reads: `name=` renames, else the path is the key. */
function pickParts(p: string): { name: string; path: string; regex?: string } {
  const [, name, rest] = /^([\w$-]+)=(.+)$/.exec(p) ?? [p, undefined, p];
  const { path, regex } = splitRegex(rest);
  return { name: name ?? path, path, regex };
}

/** The key a pick entry gives its value, without compiling the entry's regex. */
export const pickName = (p: string): string => pickParts(p).name;

export function pickEntry(p: string): { name: string; path: string; re?: RegExp } {
  const { name, path, regex } = pickParts(p);
  return { name, path, re: regex === undefined ? undefined : new RegExp(regex) };
}

/** What `re`'s group 1 (or whole match) finds in a string; undefined for a non-string or no match. */
const found = (v: unknown, re: RegExp) => {
  const m = typeof v === "string" ? re.exec(v) : null;
  return m ? (m[1] ?? m[0]) : undefined;
};

/**
 * The keys an item of the result can carry, when the recipe names them: the pick's, else the fields
 * of an HTML recipe whose items come back as they are (no extract path reshaping them). Discovery
 * sends these, so a description never has to repeat (and misstate) them. A key the site leaves out
 * of an item is absent from it.
 */
export function returnedFields(r: Pick<ResponseSpec, "format" | "pick" | "html" | "extract">): string[] | undefined {
  // files.ts FileData
  if (r.format === "file") return ["name", "type", "bytes", "sha256", "path"];
  // a name picked twice is one field read from two layouts: pick keeps the path that holds a value
  if (r.pick?.length) return [...new Set(r.pick.map(pickName))];
  return r.format === "html" && r.html && !r.extract ? Object.keys(r.html.fields) : undefined;
}

/**
 * Keep only the given paths, per item for arrays. `name=path` renames the output key, and
 * `name=path~regex` keeps the part of a string that the regex's group 1 (or whole match) finds
 * (`publicId=navigationUrl~/in/([^/?]+)`); a non-string or no match drops the field.
 */
export function pick(value: unknown, paths: string[], keepEmpty = false): unknown {
  const named = paths.map((p) => {
    const entry = pickEntry(p);
    return { ...entry, steps: compile(entry.path) };
  });
  const one = (item: unknown) => {
    if (!item || typeof item !== "object") return item;
    const out: Record<string, unknown> = {};
    for (const { name, steps, re } of named) {
      let v = readPath(item, steps);
      if (re) v = found(v, re);
      if (v !== undefined) {
        if (name === "__proto__")
          Object.defineProperty(out, name, { value: v, enumerable: true, configurable: true, writable: true });
        else out[name] = v;
      }
    }
    return out;
  };
  if (!Array.isArray(value)) return one(value);
  // an item with none of the fields (a shelf, an ad, a logo entity) is not a result: drop it, not {}
  const items = value.map(one);
  return keepEmpty ? items : items.filter((x) => !(x && typeof x === "object" && !Object.keys(x).length));
}

/** Attribute values that are addresses: a relative one needs the page's own address to be usable. */
const URL_ATTRS = new Set(["href", "src"]);

/** Relative value resolved against the page's final address; otherwise the value untouched. */
const address = (v: string, attr: string, base: string): string => {
  if (!URL_ATTRS.has(attr.toLowerCase())) return v;
  try {
    return new URL(v, base).href;
  } catch {
    return v; // not a URL on its own: a relative junk value stays readable
  }
};

const UNSHOWN_TAGS = new Set(["script", "style", "noscript", "template"]);
const HIDDEN_STYLE =
  /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))\s*(?:!\s*important\s*)?(?:;|$)/i;

/**
 * An element the page does not show: script, style, noscript or template, the `hidden` attribute
 * (but `until-found`, a collapsed section a find reveals), or an inline display:none or
 * visibility:hidden. Text an agent reads and the user never sees is where injected instructions
 * hide. `aria-hidden` is shown: it hides from screen readers only, and is often the visible copy.
 */
function unshown(el: HTMLElement): boolean {
  const hidden = el.getAttribute("hidden");
  return (
    UNSHOWN_TAGS.has(el.rawTagName?.toLowerCase() ?? "") ||
    (hidden !== undefined && hidden.toLowerCase() !== "until-found") ||
    HIDDEN_STYLE.test(el.getAttribute("style") ?? "")
  );
}

/**
 * Each `<name...` in `body`: where it starts and its text up to its own `>`, however long its
 * attributes, or the rest of the body when nothing closes it. One pattern across the body
 * (`<input[^>]*name=`) rescans it from every tag that never closes; here the search for the next tag
 * goes on after this one's `>`, so each character is read once.
 */
export function* tagsOf(body: string, name: string): Generator<{ at: number; text: string }> {
  const open = new RegExp(`<${name}`, "gi");
  for (let m = open.exec(body); m; m = open.exec(body)) {
    const close = body.indexOf(">", m.index);
    const end = close < 0 ? body.length : close;
    yield { at: m.index, text: body.slice(m.index, end) };
    open.lastIndex = end;
  }
}

/**
 * The most elements a page may hold, and the most closing tags, comments and CDATA sections: each of
 * those ends a run of text, which is a node too. The parsed tree keeps 0.7 to 1.3 KB of heap for an
 * element and 0.2 KB for a text node, so one tree takes at most 250 to 350 MiB: the body cap bounds
 * the bytes read, not what parsing them allocates.
 */
export const MAX_PAGE_ELEMENTS = 200_000;

/** A page with more elements than are parsed. The site answers the same again: no retry, tier or heal helps. */
export class PageTooLarge extends Error {}

// More comment or CDATA openers that nothing closes than a page has: the parser rescans to the page's end from each.
const UNCLOSED_OPENERS = 64;

/**
 * `body` cut at the first comment or CDATA opener that nothing closes, when it has that many of them: a
 * browser reads the rest as that one's text. Read in order as the parser does, so an opener inside a
 * comment that does close is none; each close is looked for once, and never again after one is missing.
 */
function cutUnclosed(body: string): string {
  const kind = (open: string, close: string) => ({ open, close, next: body.indexOf(open), first: -1, unclosed: 0 });
  const comment = kind("<!--", "-->");
  const cdata = kind("<![CDATA[", "]]>");
  for (let i = 0; ; ) {
    for (const k of [comment, cdata]) if (k.next >= 0 && k.next < i) k.next = body.indexOf(k.open, i);
    // whichever opens first
    const k = cdata.next < 0 || (comment.next >= 0 && comment.next < cdata.next) ? comment : cdata;
    if (k.next < 0) return body;
    const end = k.first < 0 ? body.indexOf(k.close, k.next + k.open.length) : -1;
    if (end >= 0) i = end + k.close.length;
    else {
      if (k.first < 0) k.first = k.next;
      if (++k.unclosed > UNCLOSED_OPENERS) return body.slice(0, k.first);
      i = k.next + k.open.length;
    }
  }
}

/**
 * The most steps the parser's repair of unclosed elements may take: a tenth of a second where measured.
 * It takes each element still open at the page's end out of the tree and moves its children up one at
 * a time, each move a pass over the ones left: 41 s for 8,000 nested elements, 8 s for one holding
 * 40,000 children.
 */
const MAX_REPAIR_STEPS = 40_000_000;

/**
 * An upper bound on the steps that repair takes on `root`, a tree parsed with the unclosed elements
 * left in place, or undefined when it has nothing to do. Those elements are a chain of last children
 * from the root down, and an element that closed has a range reaching past its opening tag. The repair
 * leaves the root's own child as it is, so a chain of one is the same tree either way.
 */
function repairSteps(root: HTMLElement, page: string): number | undefined {
  const children: number[] = [];
  for (let node = root.lastChild; node?.nodeType === 1; ) {
    const el = node as HTMLElement;
    const openEnd = page.indexOf(">", el.range[0] + 1 + el.rawTagName.length + el.rawAttrs.length) + 1;
    if (el.range[1] !== openEnd) break;
    // the parser closed every row and cell before this one where the next began: the repair would only drop it
    if (/^t[dhr]$/i.test(el.rawTagName)) return undefined;
    children.push(el.childNodes.length);
    node = el.lastChild;
  }
  if (children.length < 2) return undefined;
  let steps = 0;
  // an element's children when its turn comes are at most its own and those of every one below it
  for (let i = children.length - 1, moved = 0; i >= 1; i--) {
    moved += children[i]!;
    steps += moved * moved;
  }
  return steps;
}

/**
 * node-html-parser's parse of a site's page, which every one goes through. Refused past
 * MAX_PAGE_ELEMENTS before the tree is built. A page whose unclosed elements would take the parser
 * too long to repair (hundreds nested, or one holding thousands of children) keeps them where they
 * are, each holding what follows it, which takes time in line with the page's size, and so does one that
 * ends inside a table, whose last row the repair would drop; any other page parses as the parser's default does.
 */
export function parsePage(body: string): HTMLElement {
  let openers = 0;
  let others = 0;
  for (let i = body.indexOf("<"); i >= 0; i = body.indexOf("<", i + 1)) {
    const c = body.charCodeAt(i + 1);
    const letter = (c | 32) >= 97 && (c | 32) <= 122; // a letter after `<` opens an element; a bare `<` is text
    if (letter ? ++openers > MAX_PAGE_ELEMENTS : (c === 47 || c === 33) && ++others > MAX_PAGE_ELEMENTS)
      throw new PageTooLarge(
        `the page holds more than ${MAX_PAGE_ELEMENTS} ${letter ? "elements" : "closing tags, comments and CDATA sections"}; refused before parsing it`,
      );
  }
  const page = cutUnclosed(body);
  // A parse that a deadline stopped (deadline.ts) can leave the parser's shared attribute pattern part way
  // through a tag, and the next page's first element would lose its id and classes. The parser runs that
  // pattern only on a tag with an id or a class, to its end, which resets it.
  parseHtml('<i id="">');
  const kept = parseHtml(page, { parseNoneClosedTags: true });
  const steps = repairSteps(kept, page);
  return steps === undefined || steps > MAX_REPAIR_STEPS ? kept : parseHtml(page);
}

/** The page parsed, without the elements it does not show; `<head>`'s `<base>` stays. */
export function parseShown(body: string): HTMLElement {
  const doc = parsePage(body);
  const stack = [doc];
  for (let el = stack.pop(); el; el = stack.pop()) {
    // one new child list per parent, as `remove()` leaves it: removing one at a time copies the list for each
    let kept: Node[] | undefined;
    const children = el.childNodes;
    for (let i = 0; i < children.length; i++) {
      const c = children[i]!;
      if (c.nodeType === 1 && unshown(c as HTMLElement)) {
        kept ??= children.slice(0, i);
        (c as { parentNode: HTMLElement | null }).parentNode = null;
        continue;
      }
      kept?.push(c);
      if (c.nodeType === 1) stack.push(c as HTMLElement);
    }
    if (kept) el.childNodes = kept;
  }
  return doc;
}

/** What a browser resolves the page's links against: its first `<base href>`, else its own address. */
function documentBase(doc: HTMLElement, url: string): string {
  const href = doc.querySelector("base[href]")?.getAttribute("href");
  try {
    return href ? new URL(href, url).href : url;
  } catch {
    return url;
  }
}

/** An html field as its parts: `all:` asks for every match, `@attr` for an attribute, and the rest is the selector. */
export function fieldSelector(field: string): { all: boolean; css: string; attr?: string } {
  const all = field.startsWith("all:");
  const sel = all ? field.slice(4) : field;
  const m = /^(.*?)@([\w:-]+)$/.exec(sel);
  return { all, css: (m ? m[1]! : sel).trim(), ...(m ? { attr: m[2]! } : {}) };
}

/**
 * `fields` values are "<css>" (text) or "<css>@attr"; an empty css means the item itself.
 * An "all:" prefix returns every match as a list (a book's genres, a post's tags), [] when none.
 * `base` (the page's final address, redirects included) makes `@href`/`@src` values usable as-is:
 * a relative link is resolved against it (or the page's `<base href>`), a scheme-carrying value stays.
 */
export function extractHtml(
  body: string,
  recipe: { items: string; fields: Record<string, string> },
  base?: string,
): Record<string, string | string[] | undefined>[] {
  return extractHtmlFrom(parseShown(body), recipe, base);
}

/** extractHtml on a page already parsed by `parseShown`, which it only reads. */
export function extractHtmlFrom(
  doc: HTMLElement,
  recipe: { items: string; fields: Record<string, string> },
  base?: string,
): Record<string, string | string[] | undefined>[] {
  base &&= documentBase(doc, base);
  const fields = Object.entries(recipe.fields).map(([name, field]) => {
    const { all, css, attr } = fieldSelector(field);
    const value = (t: HTMLElement): string | undefined => {
      const raw = attr ? t.getAttribute(attr) : t.text.replace(/\s+/g, " ").trim();
      return raw && base && attr ? address(raw, attr, base) : raw;
    };
    return { name, all, css, value };
  });
  return doc.querySelectorAll(recipe.items).map((el) => {
    const out: Record<string, string | string[] | undefined> = {};
    for (const { name, all, css, value } of fields) {
      if (all) out[name] = (css ? el.querySelectorAll(css) : [el]).map(value).filter((v): v is string => !!v);
      else {
        const target = css ? el.querySelector(css) : el;
        out[name] = target ? value(target) : undefined;
      }
    }
    return out;
  });
}

/** JSON embedded in a document; the regex's group 1 marks where the JSON value starts. */
export function extractEmbedded(body: string, regex: string): unknown {
  const m = new RegExp(regex, "d").exec(body);
  if (!m || m[1] === undefined) return undefined;
  const start = m.indices![1]![0];
  try {
    return parseJson(body.slice(start, jsonValueEnd(body, start)));
  } catch {
    try {
      return parseJson(m[1]);
    } catch {
      return undefined;
    }
  }
}

/**
 * Body -> extracted value per the op's response spec. Undefined when the extract path is missing.
 * `contentType`: the answer's, when it came with one (`parseBody`).
 */
export function extract(res: ResponseSpec, body: string, base?: string, contentType?: string): unknown {
  let data: unknown;
  if (res.format === "html") data = res.html ? extractHtml(body, res.html, base) : body;
  else if (res.format === "embedded") data = res.embedded ? extractEmbedded(body, res.embedded.regex) : undefined;
  else data = parseBody(body, res.xssiPrefix, contentType);
  return narrow(res, data);
}

/** What `extract` keeps of the value read from the body: the extract path, then the pick. */
export function narrow(res: Pick<ResponseSpec, "extract" | "pick">, data: unknown): unknown {
  if (res.extract && data !== undefined) data = getPath(data, res.extract);
  if (res.pick?.length && data !== undefined) data = pick(data, res.pick);
  return data;
}

/**
 * The caller's slice of an answer: array items whose `range.field` is a date inside
 * `[args[range.from], args[range.to]]`, inclusive. A page's own request may cover a wider window
 * (Google Flights' calendar shows about two months); this keeps the contract to the dates asked for.
 * An item with no such field, a bound that is not a string, or an answer that is no array is left as
 * it is: a moved field stays visible to drift detection, not silently dropped as "no results".
 */
export function withinRange(
  value: unknown,
  range: { field: string; from: string; to: string },
  args: Record<string, unknown>,
): unknown {
  if (!Array.isArray(value)) return value;
  const from = args[range.from];
  const to = args[range.to];
  if (typeof from !== "string" || typeof to !== "string") return value;
  return value.filter((item) => {
    const date = getPath(item, range.field);
    return typeof date !== "string" || (date >= from && date <= to);
  });
}

const size = (v: unknown) => (JSON.stringify(v) ?? "null").length;

/**
 * An array's JSON length, item by item, stopping at the first item past `budget`: `total` is exact when
 * it fits, else just past the budget, and `sizes` holds every item read, so none is serialized again.
 */
function arraySize(v: unknown[], budget: number): { total: number; sizes: number[] } {
  const sizes: number[] = [];
  let total = 2;
  for (let i = 0; i < v.length; i++) {
    const n = size(v[i]);
    sizes.push(n);
    total += n + (i > 0 ? 1 : 0);
    if (total > budget) break;
  }
  return { total, sizes };
}
// A member at most this big is kept whole or dropped, never shortened: a number or a short string can't be.
const ATOM = 200;

/**
 * v in at most `budget` JSON chars: strings cut, arrays cut at an item boundary (never below one
 * item while one fits), objects keep their members in order with the biggest ones shortened to a
 * common cap, then drop trailing members. undefined when not even an empty container fits.
 */
function cut(v: unknown, budget: number, total = size(v), sizes?: number[]): unknown {
  if (total <= budget) return v;
  if (budget < 2) return undefined;
  if (typeof v === "string") {
    const prefix = v.slice(0, budget - 2);
    if (size(prefix) <= budget) return prefix;
    // Escapes can take several JSON characters. Count their actual cost without splitting code points.
    let remaining = budget - 2;
    let end = 0;
    for (const char of v) {
      remaining -= size(char) - 2;
      if (remaining < 0) break;
      end += char.length;
    }
    return v.slice(0, end);
  }
  if (Array.isArray(v)) {
    const out: unknown[] = [];
    let used = 2;
    for (let i = 0; i < v.length; i++) {
      const item = v[i];
      const n = sizes?.[i] ?? size(item);
      if (used + n + (out.length ? 1 : 0) > budget) {
        if (!out.length) {
          const one = cut(item, budget - 2, n);
          if (one !== undefined) out.push(one);
        }
        break;
      }
      out.push(item);
      used += n + (out.length > 1 ? 1 : 0);
    }
    return out;
  }
  if (v && typeof v === "object") {
    const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined);
    // one pass for every member's size: "key":value
    const cost = entries.map(([k, x]) => ({ key: size(k) + 1, value: size(x) }));
    // Water-fill: the largest cap (>= ATOM) at which every member fits, members above it shortened.
    const room = budget - 2 - Math.max(0, entries.length - 1);
    const sorted = cost.map((c) => c.key + c.value).sort((a, b) => a - b);
    let cap = Infinity;
    let below = 0;
    for (let i = 0; i < sorted.length; i++) {
      const left = sorted.length - i;
      if (below + sorted[i]! * left > room) {
        cap = Math.max(Math.min(ATOM, budget - 2), Math.floor((room - below) / left));
        break;
      }
      below += sorted[i]!;
    }
    const out: Record<string, unknown> = {};
    let used = 2;
    for (let i = 0; i < entries.length; i++) {
      const [k, x] = entries[i]!;
      const c = cost[i]!;
      const value = c.key + c.value <= cap ? x : cut(x, cap - c.key, c.value);
      if (value === undefined) continue;
      const n = c.key + (value === x ? c.value : size(value)) + (used > 2 ? 1 : 0);
      // ponytail: once the members stop fitting the rest are dropped; the note counts them
      if (used + n > budget) break;
      out[k] = value;
      used += n;
    }
    return out;
  }
  return undefined;
}

/** How much of an answer the cap kept, as fields a caller can branch on; the sentence is for people. */
export interface Truncation {
  /** a list cut at an item boundary: items kept, and how many there were */
  shownItems?: number;
  totalItems?: number;
  shownChars: number;
  /** the answer's JSON length; absent for a list, whose length is not measured past the cap */
  totalChars?: number;
  capChars: number;
  /** set when the full answer was kept locally and can be read with get_result */
  resultId?: string;
}

/**
 * Hard cap on what goes back to the agent: the result is never over maxChars. Arrays are cut at an
 * item boundary, and an item too big on its own is cut rather than dropped, so the output never
 * reads as "no results". Strings are cut as strings; objects stay objects (their biggest members
 * shortened, then trailing members dropped), never cut JSON text. The note says what was cut, and
 * `truncation` says the same as counts.
 */
export function capOutput(
  value: unknown,
  maxChars = 20_000,
  hint = "narrow with pick or extract",
): { data: unknown; truncated?: string; truncation?: Truncation } {
  const sized = Array.isArray(value) ? arraySize(value, maxChars) : undefined;
  const total = sized ? sized.total : size(value);
  if (total <= maxChars) return { data: value };
  const data = cut(value, maxChars, total, sized?.sizes) ?? null;
  if (Array.isArray(value)) {
    const n = (data as unknown[]).length;
    const whole = n > 0 && (data as unknown[])[n - 1] === value[n - 1];
    return {
      data,
      truncated: `showing ${n} of ${value.length} items${n && !whole ? " (the last one cut to fit)" : ""} (cap ${maxChars} chars); ${hint}`,
      truncation: { shownItems: n, totalItems: value.length, shownChars: size(data), capChars: maxChars },
    };
  }
  if (value && typeof value === "object" && data && typeof data === "object") {
    const all = Object.keys(value);
    const kept = Object.keys(data);
    const shortened = kept.filter(
      (k) => (data as Record<string, unknown>)[k] !== (value as Record<string, unknown>)[k],
    ).length;
    return {
      data,
      truncated: `cut to ${size(data)} of ${total} chars (cap ${maxChars}): showing ${kept.length} of ${all.length} keys${shortened ? `, ${shortened} of them shortened` : ""}; ${hint}`,
      truncation: { shownChars: size(data), totalChars: total, capChars: maxChars },
    };
  }
  return {
    data,
    truncated: `cut to ${size(data)} of ${total} chars (cap ${maxChars}); ${hint}`,
    truncation: { shownChars: size(data), totalChars: total, capChars: maxChars },
  };
}

// numeric ids, short upper-case codes (SFO, US), and ids with digits (item-85809106, u_123)
const ID_KEY = /^(\d+|[A-Z0-9]{2,5}|[\w:.-]*\d[\w:.-]*)$/;

/**
 * Key paths -> types (first array item only; an id-keyed map as "*"), for drift detection.
 * `optional` (a learned answer's): a path of a first item that another item of its list lacks is
 * typed "null", as a value learned null is, so its absence later is no drift.
 */
export function inferShape(value: unknown, maxPaths = 200, optional = false): Record<string, string> {
  const out: Record<string, string> = {};
  let n = 0;
  const visit = (v: unknown, path: string, depth: number) => {
    if (n >= maxPaths) return;
    const type = v === null ? "null" : Array.isArray(v) ? "array" : typeof v;
    if (path) {
      out[path] = type;
      n++;
    }
    if (depth >= 6) return;
    if (Array.isArray(v)) {
      if (!v.length) return;
      const at = `${path}[]`;
      const before = new Set(Object.keys(out));
      visit(v[0], at, depth + 1);
      if (!optional || v[0] === null || typeof v[0] !== "object") return;
      const own = Object.keys(out).filter((k) => !before.has(k) && k !== at);
      for (const item of v.slice(1)) {
        if (item === null || typeof item !== "object") continue;
        const has = inferShape(item, maxPaths);
        for (const k of own) {
          const rel = k.slice(at.length).replace(/^\./, "");
          if (!(rel in has)) out[k] = "null";
        }
      }
    } else if (type === "object") {
      const entries = Object.entries(v as Record<string, unknown>);
      // An id-keyed map (airports: {SFO: {...}}) has different keys for other args: its keys are "*".
      if (entries.length && entries.every(([k, c]) => ID_KEY.test(k) && c !== null && typeof c === "object")) {
        visit(entries[0]![1], path ? `${path}.*` : "*", depth + 1);
      } else {
        for (const [k, c] of entries) visit(c, path ? `${path}.${k}` : k, depth + 1);
      }
    }
  };
  visit(value, "", 0);
  return out;
}
