/**
 * A page's address to the installed reads it is, each with the args the address holds, by the specs'
 * own `trigger.url` templates. Pure: it reads no file and sends nothing. The address is untrusted text:
 * it is compared with a template by plain string search, never made into a regex.
 */
import { decode } from "./codec.js";
import { DEADLINE, DeadlineExceeded, within } from "./deadline.js";
import { siteOf } from "./domain.js";
import { requestArgs } from "./http.js";
import { credentialArgs, isCredential, REDACTED, URLISH } from "./secrets.js";
import type { Operation, Site } from "./spec.js";

export interface UrlMatch {
  site: string;
  op: string;
  description?: string;
  /** what the address holds; a param it leaves out takes its default in the call */
  args: Record<string, unknown>;
}

/** Text with holes: `literals[0] {holes[0]} literals[1] ...`, always one literal more than holes. */
interface Pattern {
  literals: string[];
  holes: string[];
}

/** One `/`-separated path, or one hash route, with its query. */
interface Page {
  segments: Pattern[];
  query: [string, Pattern][];
}

interface Template {
  host: Pattern;
  page: Page;
  /** a hash route (`#/invoices/{id}`): another page of the app; any other fragment is only a place on the page */
  route?: Page;
}

/** A page of the address: its path still encoded, so an encoded slash is no separator. */
interface Place {
  path: string;
  query: URLSearchParams;
  /** the query as it was typed, `?` included */
  search: string;
}

const decodePath = (text: string) => decode(text, false);
/** The pluses go first, so text that does not decode still has its spaces, as in URLSearchParams. */
const decodeQuery = (text: string) => decode(text.replaceAll("+", " "), false);

/** A template's text, its holes read as `fillTemplate` reads them (`{{` and `}}` are braces). */
function pattern(text: string, read: (literal: string) => string): Pattern {
  const literals = [""];
  const holes: string[] = [];
  text.split(/(\{\{|\}\}|\{[^{}]+\})/).forEach((part, i) => {
    const hole = i % 2 && part !== "{{" && part !== "}}";
    if (hole) {
      holes.push(part.slice(1, -1));
      literals.push("");
    } else literals[literals.length - 1] += i % 2 ? part.charAt(0) : part;
  });
  return { literals: literals.map(read), holes };
}

const bare = (host: string) => (host.startsWith("www.") ? host.slice(4) : host);

/** A path's segments: a trailing slash does not matter. */
const segmentsOf = (path: string) => {
  const inner = path.slice(path.startsWith("/") ? 1 : 0, path.endsWith("/") ? -1 : undefined);
  return inner ? inner.split("/") : [];
};

const pageOf = (path: string, query: string | undefined): Page => ({
  segments: segmentsOf(path).map((s) => pattern(s, decodePath)),
  query: (query ?? "")
    .split("&")
    .filter(Boolean)
    .map((pair) => {
      const eq = pair.indexOf("=");
      const [k, v] = eq < 0 ? [pair, ""] : [pair.slice(0, eq), pair.slice(eq + 1)];
      return [decodeQuery(k), pattern(v, decodeQuery)];
    }),
});

const ROUTE = /^!?(\/[^?]*)(?:\?(.*))?$/;

/** Split by hand, not by `URL`, which would encode the braces and refuse some hosts with a hole. */
function templateOf(url: string): Template | undefined {
  const m = /^https?:\/\/([^/?#]+)([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/i.exec(url);
  if (!m) return undefined;
  const [, authority = "", path = "", query, fragment] = m;
  let host = pattern(authority, (s) => s.toLowerCase());
  if (!host.holes.length) {
    if (!URL.canParse(`https://${authority}`)) return undefined;
    host = pattern(new URL(url.slice(0, url.indexOf("://") + 3) + authority).host, String);
  }
  host.literals[0] = bare(host.literals[0]!);
  const route = ROUTE.exec(fragment ?? "");
  return { host, page: pageOf(path, query), ...(route ? { route: pageOf(route[1]!, route[2]) } : {}) };
}

/** What the address gives each param; false when a param would get two different values. */
class Held {
  readonly values = new Map<string, string>();
  set(param: string, value: string): boolean {
    const had = this.values.get(param);
    if (had === undefined) this.values.set(param, value);
    return had === undefined || had === value;
  }
}

/**
 * Whether `text` is the pattern with some value, of a character or more, in each hole. A text the holes
 * could share out in two ways ("a-b-c" as `{x}-{y}`) does not fit: either reading would be a guess.
 */
function fits({ literals, holes }: Pattern, text: string, held: Held): boolean {
  const first = literals[0]!;
  if (!holes.length) return text === first;
  const last = literals.at(-1)!;
  if (text.length < first.length + last.length + holes.length || !text.startsWith(first) || !text.endsWith(last))
    return false;
  const inner = text.slice(first.length, text.length - last.length);
  const between = literals.slice(1, -1);
  const starts: number[] = [];
  let from = 0;
  for (const literal of between) {
    const at = literal ? inner.indexOf(literal, from + 1) : -1;
    if (at < 0) return false;
    starts.push(at);
    from = at + literal.length;
  }
  if (from >= inner.length) return false;
  let end = inner.length;
  for (let i = between.length - 1; i >= 0; i--) {
    const at = inner.lastIndexOf(between[i]!, end - between[i]!.length - 1);
    if (at !== starts[i]) return false;
    end = at;
  }
  return holes.every((hole, i) =>
    held.set(hole, inner.slice(i ? starts[i - 1]! + between[i - 1]!.length : 0, starts[i] ?? inner.length)),
  );
}

/**
 * Whether a param takes several path segments (`docs/Web/API/fetch`): it is named `path`, or a value the
 * spec gives for it holds a slash. Without this, `/{owner}/{repo}` would take every deeper page.
 */
function takesSlashes(op: Operation, param: string): boolean {
  if (param === "path") return true;
  const p = op.params.find((x) => x.name === param);
  const checked = (op.checks ?? []).filter((c) => c.expect === "result").map((c) => c.args[param]);
  return [p?.example, p?.default, ...checked].some((v) => typeof v === "string" && v.includes("/"));
}

/** How closely a template names the address, most telling first: compared in order, more is better. */
type Rank = number[];

/** Whether the place is the template's page. A param it leaves out is judged later, with the rest of the args. */
function matchPage(op: Operation, page: Page, at: Place, held: Held): Rank | undefined {
  const { segments } = page;
  const given = segmentsOf(at.path);
  const extra = given.length - segments.length;
  const whole = (p: Pattern) => p.holes.length === 1 && p.literals.every((l) => !l);
  let spans = -1;
  if (extra > 0) {
    // one param can take the extra segments; two could share them out in several ways
    const able = segments.flatMap((p, i) => (p.holes.length === 1 && takesSlashes(op, p.holes[0]!) ? [i] : []));
    if (able.length !== 1) return undefined;
    spans = able[0]!;
  }
  let i = 0;
  for (const [n, p] of segments.entries()) {
    if (i >= given.length) {
      if (segments.slice(n).every(whole)) break;
      return undefined;
    }
    const count = n === spans ? extra + 1 : 1;
    let raw = given.slice(i, i + count).join("/");
    i += count;
    // a page's address inside the path (web.archive.org/web/*/https://...) keeps its own end
    if (n === segments.length - 1 && whole(p) && URLISH.test(raw))
      raw += `${at.path.endsWith("/") ? "/" : ""}${at.search}`;
    if (!fits(p, decodePath(raw), held)) return undefined;
  }
  let queryHeld = 0;
  for (const [key, p] of page.query) {
    if (!p.holes.length) {
      if (!at.query.getAll(key).includes(p.literals[0]!)) return undefined;
      continue;
    }
    const value = at.query.get(key);
    if (!value) continue;
    if (!fits(p, value, held)) return undefined;
    queryHeld++;
  }
  return [
    segments.filter((p) => !p.holes.length).length,
    page.query.filter(([, p]) => !p.holes.length).length,
    segments.filter((p) => p.holes.length && !whole(p)).length,
    Math.min(0, extra),
    queryHeld,
    -Math.max(0, extra),
  ];
}

/**
 * The page address a query is, when it is nothing else: http(s), or no scheme (`arxiv.org/abs/1706.03762`),
 * read as https.
 */
export function addressOf(query: string): URL | undefined {
  const text = query.trim();
  if (!text || /\s/.test(text)) return undefined;
  const scheme = URLISH.test(text);
  if (scheme && !/^https?:/i.test(text)) return undefined;
  try {
    const u = new URL(scheme ? text : `https://${text}`);
    return scheme || u.hostname.includes(".") || u.hostname === "localhost" ? u : undefined;
  } catch {
    return undefined;
  }
}

/** The address's host as each site knows it: an alias (imdb.com) stands for the domain of the site's baseUrl. */
function hostsFor(site: Site, u: URL): string[] {
  const port = u.port ? `:${u.port}` : "";
  const host = u.hostname;
  const alias = site.aliases?.find((a) => host === a || host.endsWith(`.${a}`));
  const own = alias && URL.canParse(site.baseUrl) ? siteOf(new URL(site.baseUrl).hostname) : undefined;
  return [host, ...(own ? [host.slice(0, host.length - alias!.length) + own] : [])].map((h) => bare(h) + port);
}

/**
 * The args as the call will take them, or undefined when one is refused: a required param the address
 * does not hold, or a value outside its param's pattern, enum or bounds.
 */
function checkedArgs(op: Operation, held: Held): Record<string, unknown> | undefined {
  const given = Object.fromEntries(held.values);
  try {
    const taken = within(() => requestArgs(op, given), DEADLINE.args);
    // a number too long for a double stays text: JSON has no bigint, and a call reads the digits
    return Object.fromEntries(Object.entries(given).map(([k, v]) => [k, typeof taken[k] === "bigint" ? v : taken[k]]));
  } catch (e) {
    if (e instanceof DeadlineExceeded) throw e;
    return undefined;
  }
}

/**
 * The reads of `sites` whose page `address` is, the most specific template first. Every one that fits is
 * returned: which is meant is the caller's choice. A write is never among them.
 *
 * An address is a template's page when the host is the same (with or without `www.`, by an alias too),
 * each literal path segment and query param is there, and what stands at the holes passes the params'
 * own checks. A path may stop before trailing params that have a default. Other query params, the
 * fragment (unless the template's is a hash route) and a trailing slash do not count.
 */
export function matchUrl(address: string, sites: Iterable<Site>): UrlMatch[] {
  const u = addressOf(address);
  if (!u) return [];
  const page: Place = { path: u.pathname, query: u.searchParams, search: u.search };
  const hash = ROUTE.exec(u.hash.slice(1));
  const route: Place | undefined = hash
    ? { path: hash[1]!, query: new URLSearchParams(hash[2] ?? ""), search: hash[2] ? `?${hash[2]}` : "" }
    : undefined;
  const found: { rank: Rank; match: UrlMatch }[] = [];
  for (const site of sites) {
    const hosts = hostsFor(site, u);
    for (const op of site.operations) {
      if (!op.readOnly) continue;
      const t = templateOf(op.trigger.url);
      if (!t || (t.route && !route)) continue;
      const held = new Held();
      if (!hosts.some((h) => fits(t.host, h, held))) continue;
      const rank = matchPage(op, t.page, page, held);
      const inner = t.route && matchPage(op, t.route, route!, held);
      if (!rank || (t.route && !inner)) continue;
      let args: Record<string, unknown> | undefined;
      try {
        args = checkedArgs(op, held);
      } catch {
        // the limit is wall-clock time, which a busy machine can use up too: one more try. A pattern that
        // is slow again ends its own site's matches, so a site full of them cannot hold the caller.
        try {
          args = checkedArgs(op, held);
        } catch {
          break;
        }
      }
      if (args)
        found.push({
          rank: rank.map((n, i) => n + (inner?.[i] ?? 0)),
          match: {
            site: site.name,
            op: op.name,
            ...(op.description ? { description: op.description } : {}),
            args,
          },
        });
    }
  }
  const closer = (a: Rank, b: Rank) => b.map((n, i) => n - a[i]!).find((d) => d) ?? 0;
  return found.sort((a, b) => closer(a.rank, b.rank)).map((x) => x.match);
}

/** Whether an arg that is itself an address (an archived page's) holds a credential, in its query or its user name. */
function holdsCredential(value: unknown): boolean {
  if (typeof value !== "string" || !URLISH.test(value) || !URL.canParse(value)) return false;
  const u = new URL(value);
  return !!u.password || Object.keys(credentialArgs(Object.fromEntries(u.searchParams)).values).length > 0;
}

/** A match as an answer shows it: a credential-shaped arg is not repeated, and `redacted` names it. */
export function shownMatch(m: UrlMatch): UrlMatch & { redacted?: string[] } {
  const named = Object.keys(credentialArgs(m.args).values);
  const redacted = Object.keys(m.args).filter((k) => named.includes(k) || holdsCredential(m.args[k]));
  if (!redacted.length) return m;
  return { ...m, args: { ...m.args, ...Object.fromEntries(redacted.map((k) => [k, REDACTED])) }, redacted };
}

/**
 * A query as an answer repeats it: an address without its user name, query and fragment, which can hold a token,
 * and its origin alone when its path does: a match has a `redacted` arg, or a segment reads as a credential.
 */
export function shownQuery(query: string, redacted = false): string {
  const u = addressOf(query);
  if (!u) return query;
  if (redacted || segmentsOf(u.pathname).some((s) => isCredential("", decodePath(s)) || holdsCredential(decodePath(s))))
    return u.origin;
  const page = query.trim().split(/[?#]/, 1)[0]!;
  return u.username || u.password ? page.replace(/^([a-z][a-z0-9+.-]*:\/\/)?[^/]*@/i, "$1") : page;
}
