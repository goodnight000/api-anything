/**
 * Pure pieces of search and the registry's index, with no file or network access, so the registry
 * service shares them: an op's summary, the index entry schema, and how a query scores an entry.
 */
import { createHash } from "node:crypto";
import { parse } from "tldts";
import * as z from "zod";
import { siteOf } from "./domain.js";
import { returnedFields } from "./extract.js";
import type { Operation, Site } from "./spec.js";
import { LIMITS } from "./vet.js";

export const hostsOf = (op: Operation) => {
  const urls = [op.request.url, op.trigger.url, op.trigger.softFrom];
  return [...new Set(urls.flatMap((u) => (u ? [new URL(u).hostname] : [])))];
};

/** One op as the person deciding whether to run it needs to see it. */
export function summarize(op: Operation) {
  const fields = returnedFields(op.response);
  return {
    op: `${op.name}(${op.params.map((p) => `${p.name}${p.required ? "" : "?"}`).join(", ")})${fields ? ` -> ${fields.join(", ")}` : ""}`,
    method: op.request.method.toUpperCase(),
    hosts: hostsOf(op),
    ...(op.readOnly ? {} : { write: true as const }),
    ...(op.learnedLoggedIn ? { login: true as const } : {}),
  };
}

// The index reaches the agent as text, so it is held to the limits the shared rules put on a spec.
const text = z.string().max(LIMITS.text);
const HOST = z.string().regex(/^[a-z0-9.-]{1,253}$/);
export const IndexOpSchema = z.object({
  // a signature: `name(params) -> fields`, whose name the shared rules restrict
  op: z
    .string()
    .max(2000)
    .regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}\(/),
  method: z.string().regex(/^[A-Z]{1,10}$/),
  hosts: z.array(HOST).max(20),
  write: z.literal(true).optional(),
  login: z.literal(true).optional(),
  description: text.optional(),
});
export const IndexEntrySchema = z.object({
  site: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
  displayName: z.string().max(100).optional(),
  description: text.optional(),
  /** the registrable domains the spec's ops send to or open: what a search by domain or URL matches */
  domains: z.array(HOST).max(50),
  /** other domains the site is known by (spec.ts `aliases`): matched too, below `domains` */
  aliases: z.array(HOST).max(LIMITS.aliases).optional(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  operations: z.array(IndexOpSchema).max(LIMITS.operations),
});
export const IndexSchema = z.object({ generated: z.string(), sites: z.array(IndexEntrySchema) });
export type IndexEntry = z.infer<typeof IndexEntrySchema>;

export function indexEntry(site: Site, text: string): IndexEntry {
  return {
    site: site.name,
    ...(site.displayName ? { displayName: site.displayName } : {}),
    ...(site.description ? { description: site.description } : {}),
    domains: [
      ...new Set([new URL(site.baseUrl).hostname, ...site.operations.flatMap(hostsOf)].map((h) => siteOf(h))),
    ].sort(),
    ...(site.aliases?.length ? { aliases: [...site.aliases].sort() } : {}),
    sha256: createHash("sha256").update(text).digest("hex"),
    operations: site.operations.map((op) => ({
      ...summarize(op),
      ...(op.description ? { description: op.description } : {}),
    })),
  };
}

// Words that say nothing about which site: a query is often a sentence ("the weather in paris").
export const STOP = new Set(
  "and are best can cheap find for from get how into list near new now of on one or out per show some than that the their them then this top what when where which who why with you your".split(
    " ",
  ),
);

/** A text's search words: lower-cased, no stopword, none under 3 letters, a plural `s` dropped (not "news"). */
export const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !STOP.has(w))
    .map((w) => (w.length > 4 && w.endsWith("s") && !/[su]s$/.test(w) ? w.slice(0, -1) : w));

/** An op's signature, its camelCase names split: `searchBooks(q) -> avgRating` reads as search books ... rating. */
export const opWords = (text: string) => words(text.replace(/([a-z])([A-Z])/g, "$1 $2"));

/** A query that names a domain or a URL, as its registrable domain. */
export function domainOf(query: string): string | undefined {
  const q = query.trim();
  if (!/^\S+\.\S+$/.test(q)) return undefined;
  try {
    const host = new URL(/^[a-z]+:\/\//i.test(q) ? q : `https://${q}`).hostname;
    return parse(host, { allowPrivateDomains: true }).domain ? siteOf(host) : undefined;
  } catch {
    return undefined;
  }
}

type SearchEntry = Pick<IndexEntry, "site" | "displayName" | "description" | "domains" | "aliases"> & {
  operations: { op: string; description?: string }[];
};

export interface QueryMatch {
  matched: string[];
  unmatched: string[];
}

// An action or a common output field alone does not identify a capability in a longer query.
const GENERIC = new Set(["search", "price", "title", "name", "description", "result", "data"]);

/**
 * `whole` when `w` is one of `list`, `part` when one of them contains it, else 0. A word under 5 letters
 * inside a longer one is usually another word ("book" in "booking"): no part. `contains`: the caller's own
 * test of whether a word contains `w`.
 */
export const hit = (
  w: string,
  list: readonly string[],
  whole: number,
  part: number,
  contains?: (x: string) => boolean,
) => {
  if (list.includes(w)) return whole;
  if (w.length < 5) return 0;
  return (contains ? list.some(contains) : list.some((x) => x.includes(w))) ? part : 0;
};

const unique = (xs: string[]) => [...new Set(xs)];

/** A query as every match reads it, worked out once: the domain it names, if any, and its search words. */
export interface PreparedQuery {
  readonly query: string;
  readonly domain: string | undefined;
  /** `words(query)`, each once, in order */
  readonly words: readonly string[];
}

/** A ranking prepares its query once and scores every entry with it. */
export const prepareQuery = (query: string): PreparedQuery => ({
  query,
  domain: domainOf(query),
  words: unique(words(query)),
});

const prepare = (query: string | PreparedQuery) => (typeof query === "string" ? prepareQuery(query) : query);

/** An entry's search words, split once per object: index entries are read, never edited. */
interface EntryWords {
  name: string[];
  title: string[];
  about: string[];
  descriptions: string[];
  signatures: string[];
}
const entryWords = new WeakMap<object, EntryWords>();

function wordsOfEntry(e: SearchEntry): EntryWords {
  const had = entryWords.get(e);
  if (had) return had;
  const w: EntryWords = {
    name: unique(words(e.site)),
    title: unique(words(`${e.displayName ?? ""} ${e.domains.join(" ")}`)),
    about: unique(words(e.description ?? "")),
    descriptions: unique(words(e.operations.map((o) => o.description ?? "").join(" "))),
    signatures: unique(opWords(e.operations.map((o) => o.op).join(" "))),
  };
  entryWords.set(e, w);
  return w;
}

const coverage = (query: PreparedQuery, weight: (word: string) => number) => {
  const matched: string[] = [];
  const unmatched: string[] = [];
  let total = 0;
  for (const w of query.words) {
    const s = weight(w);
    (s ? matched : unmatched).push(w);
    total += s;
  }
  // Reward covering more capabilities, without treating the user's extra constraints as negatives.
  return {
    matched,
    unmatched,
    score: unmatched.length && matched.every((w) => GENERIC.has(w)) ? 0 : total * matched.length,
  };
};

/** Query coverage in this op's own summary, not text about another op at the same site. */
export function operationMatch(op: SearchEntry["operations"][number], query: string | PreparedQuery): QueryMatch {
  const q = prepare(query);
  if (q.domain) return { matched: [], unmatched: [] };
  const signature = opWords(op.op);
  const description = words(op.description ?? "");
  const { matched, unmatched } = coverage(q, (w) => Math.max(hit(w, signature, 4, 2), hit(w, description, 1, 0.5)));
  return { matched, unmatched };
}

/** A domain or URL query's score: on a domain the site's ops call, or on one it is known by, ranked below. */
const DOMAIN_SCORE = 100;
const ALIAS_SCORE = 90;

/** Shared lexical ranking and its explanation, for the client and Worker. */
export function matchQuery(e: SearchEntry, query: string | PreparedQuery): QueryMatch & { score: number } {
  const q = prepare(query);
  const domain = q.domain;
  if (domain) {
    const score = e.domains.includes(domain) ? DOMAIN_SCORE : e.aliases?.includes(domain) ? ALIAS_SCORE : 0;
    return score ? { score, matched: [domain], unmatched: [] } : { score: 0, matched: [], unmatched: [domain] };
  }
  const { name, title, about, descriptions, signatures } = wordsOfEntry(e);
  return coverage(q, (w) =>
    Math.max(
      hit(w, name, 10, 6),
      hit(w, title, 6, 3),
      hit(w, about, 2, 1),
      hit(w, signatures, 4, 2),
      hit(w, descriptions, 1, 0.5),
    ),
  );
}

export const score = (e: SearchEntry, query: string | PreparedQuery): number => matchQuery(e, query).score;

/**
 * Whether two registrable domains are one brand in two regions: on ICANN public suffixes that differ, with
 * the same label before each (amazon.in and amazon.com, example.co.uk and example.com.au), by the Public
 * Suffix List. A domain on a private suffix (foo.github.io) is someone's own, related to nothing.
 */
export function relatedDomain(a: string, b: string): boolean {
  const icann = (d: string) => {
    const p = parse(d, { allowPrivateDomains: true });
    return p.domain === d && p.isIcann && !p.isPrivate && p.domainWithoutSuffix ? p : undefined;
  };
  const x = icann(a);
  const y = icann(b);
  return !!x && !!y && x.domainWithoutSuffix === y.domainWithoutSuffix && x.publicSuffix !== y.publicSuffix;
}
