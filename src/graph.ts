/**
 * A deterministic graph over the catalog: sites, operations, their args and returned fields, the
 * domains they call, and the words that describe them. It is built from installed specs alone (no
 * network, no model), cached by a fingerprint of the spec files, and queried by budgeted traversal:
 * a question seeds nodes, edges carry a weight and a confidence label, and only the top-ranked
 * operations reach the model. The shape borrows from graph-first context layers (typed nodes and
 * edges, clusters of a kind, traversal instead of a catalog dump); nothing here depends on one.
 *
 * Confidence says where an edge came from, never how sure the caller should be about the site:
 * `declared` (the spec says it), `observed` (a learned shape saw it), `lexical` (a word of a name or
 * description), `inferred` (reached only through shared nodes). A match's own confidence is `exact`
 * (a domain or the site's name), `lexical` (words in its own text), or `inferred` (traversal only).
 */
import { describeOperation } from "./describe.js";
import { siteOf } from "./domain.js";
import { domainOf, hit, hostsOf, opWords, words } from "./search.js";
import type { Site } from "./spec.js";

export type NodeKind = "site" | "op" | "param" | "field" | "domain" | "topic";
export type EdgeConfidence = "declared" | "observed" | "lexical" | "inferred";
export type MatchConfidence = "exact" | "lexical" | "inferred";
export type EdgeKind = "has_op" | "takes" | "returns" | "links_to" | "at_domain" | "alias_of" | "mentions";

export interface GraphNode {
  id: string;
  kind: NodeKind;
  /** the site's name, the op's name, the param's or field's name, a domain, or a topic word */
  label: string;
  /** a site's display name: what to show beside its name */
  title?: string;
  /** a site's or op's prose, cut short: the graph is a map, not the spec */
  description?: string;
  site?: string;
  op?: string;
  write?: true;
  login?: true;
  paging?: true;
  tier?: 2 | 3;
  required?: true;
  type?: string;
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: EdgeKind;
  confidence: EdgeConfidence;
  weight: number;
  /** a `returns` edge keeps this operation's own key; its node stays normalized for traversal */
  key?: string;
}

export interface Graph {
  version: 2;
  /** what the graph was built from: a hash of the spec files' paths, sizes and times */
  fingerprint: string;
  builtAt: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface ContextArg {
  name: string;
  required: boolean;
  type?: string;
  hint?: string;
}

export interface ContextOp {
  op: string;
  score: number;
  why: string[];
  args: ContextArg[];
  returns: string[];
  /** the query named this operation exactly, not just its site */
  named?: boolean;
  write?: true;
  login?: true;
  pages?: true;
  tier?: 2 | 3;
}

export interface ContextSite {
  site: string;
  title?: string;
  score: number;
  confidence: MatchConfidence;
  why: string[];
  ops: ContextOp[];
  /** the query named this site's whole name, independently of score */
  named?: boolean;
  /** eligible operations before the rendering budget trimmed the list */
  opCount?: number;
  /** operations the query named directly, before the rendering budget trimmed the list */
  namedOpCount?: number;
}

export interface ContextAlso {
  site: string;
  op: string;
  score: number;
  via: string;
}

export interface Context {
  query: string;
  sites: ContextSite[];
  also: ContextAlso[];
  truncated: boolean;
  chars: number;
  stats: { nodes: number; edges: number };
}

/** Fields every list has: a hub on them would connect unrelated sites, so they make no field node. */
const FIELD_NOISE = new Set(
  "id ids url urls href link links name title titles description descriptions text type types status code message error errors count total page pages limit offset cursor next prev previous image images thumbnail avatar date time timestamp created updated year value values data result results item items index size length slug key label html content summary source language locale currency symbol amount".split(
    " ",
  ),
);

const noisyField = (name: string) => {
  const w = name.toLowerCase();
  return FIELD_NOISE.has(w) || FIELD_NOISE.has(w.replace(/s$/, ""));
};

const siteId = (name: string) => `site:${name}`;
const opId = (site: string, op: string) => `op:${site}/${op}`;
const paramId = (site: string, op: string, param: string) => `param:${site}/${op}/${param}`;
const fieldId = (name: string) => `field:${name.toLowerCase()}`;
const domainId = (domain: string) => `domain:${domain}`;
const topicId = (word: string) => `topic:${word}`;

/** Build the graph. Deterministic: the same specs always give the same nodes and edges, in order. */
export function buildGraph(sites: Site[], fingerprint = ""): Graph {
  const ordered = [...sites].sort((a, b) => a.name.localeCompare(b.name));
  // A link may point at an op that sorts later: know the whole catalog before adding any edge.
  const allOps = new Set(ordered.flatMap((s) => s.operations.map((op) => opId(s.name, op.name))));
  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const topicText: { from: string; text: string }[] = [];
  const topicSites = new Map<string, Set<string>>();

  const node = (n: GraphNode) => {
    if (!nodes.has(n.id)) nodes.set(n.id, n);
    return n;
  };
  const edge = (from: string, to: string, kind: EdgeKind, confidence: EdgeConfidence, weight: number, key?: string) =>
    edges.push({ from, to, kind, confidence, weight, ...(key ? { key } : {}) });

  const topic = (from: string, site: string, text: string, cap: number) => {
    topicText.push({ from, text });
    for (const w of words(text).slice(0, cap)) {
      let set = topicSites.get(w);
      if (!set) {
        set = new Set();
        topicSites.set(w, set);
      }
      set.add(site);
    }
  };

  for (const site of ordered) {
    const id = siteId(site.name);
    node({
      id,
      kind: "site",
      label: site.name,
      ...(site.displayName ? { title: site.displayName } : {}),
      ...(site.description ? { description: cut(site.description, 240) } : {}),
      site: site.name,
    });
    topic(id, site.name, `${site.name} ${site.displayName ?? ""} ${site.description ?? ""}`, 8);

    const domains = new Set<string>();
    let baseHost: string | undefined;
    try {
      baseHost = new URL(site.baseUrl).hostname;
    } catch {
      /* a malformed baseUrl names no domain; skip it rather than crash graph building */
    }
    if (baseHost) domains.add(siteOf(baseHost));
    for (const alias of site.aliases ?? []) domains.add(siteOf(alias));
    for (const op of site.operations) for (const host of hostsOf(op)) domains.add(siteOf(host));
    for (const d of [...domains].sort()) {
      node({ id: domainId(d), kind: "domain", label: d });
      edge(id, domainId(d), (site.aliases ?? []).includes(d) ? "alias_of" : "at_domain", "declared", 0.9);
    }

    for (const op of [...site.operations].sort((a, b) => a.name.localeCompare(b.name))) {
      const opNode = opId(site.name, op.name);
      node({
        id: opNode,
        kind: "op",
        label: op.name,
        ...(op.description ? { description: cut(op.description, 240) } : {}),
        site: site.name,
        op: op.name,
        ...(op.readOnly ? {} : { write: true as const }),
        ...(op.learnedLoggedIn ? { login: true as const } : {}),
        ...(op.paging ? { paging: true as const } : {}),
        ...(op.minTier > 1 ? { tier: op.minTier as 2 | 3 } : {}),
      });
      edge(id, opNode, "has_op", "declared", 1);

      for (const p of op.params) {
        const pid = paramId(site.name, op.name, p.name);
        node({
          id: pid,
          kind: "param",
          label: p.name,
          site: site.name,
          op: op.name,
          type: p.type,
          ...(p.required ? { required: true as const } : {}),
        });
        edge(opNode, pid, "takes", "declared", 0.45);
      }

      let output: ReturnType<typeof describeOperation>["output"] | undefined;
      try {
        output = describeOperation(site, op.name).output;
      } catch {
        output = undefined;
      }
      for (const [name, hint] of Object.entries(output?.fields ?? {})) {
        if (noisyField(name)) continue;
        const fid = fieldId(name);
        node({ id: fid, kind: "field", label: name, ...(hint.type ? { type: hint.type } : {}) });
        edge(opNode, fid, "returns", hint.source === "declared" ? "declared" : "observed", 0.5, name);
      }

      for (const link of op.links ?? []) {
        const target = opId(site.name, link.to.op);
        if (allOps.has(target)) edge(opNode, target, "links_to", "declared", 1.2);
      }

      topic(opNode, site.name, `${op.name} ${op.description ?? ""} ${op.params.map((p) => p.name).join(" ")}`, 6);
    }
  }

  // A topic kept only when a few sites share it: one site's own word adds nothing (its ops already
  // match), and a word most sites use would connect the whole catalog into one blob.
  const maxDf = Math.max(4, Math.ceil(ordered.length * 0.06));
  const kept = new Set([...topicSites].filter(([, s]) => s.size >= 2 && s.size <= maxDf).map(([w]) => w));
  for (const { from, text } of topicText) {
    for (const w of new Set(words(text))) {
      if (!kept.has(w)) continue;
      node({ id: topicId(w), kind: "topic", label: w });
      edge(from, topicId(w), "mentions", "lexical", from.startsWith("site:") ? 0.5 : 0.35);
    }
  }

  return { version: 2, fingerprint, builtAt: new Date().toISOString(), nodes: [...nodes.values()], edges };
}

const cut = (text: string, n: number) => (text.length <= n ? text : `${text.slice(0, n - 1)}…`);

export function graphStats(g: Graph) {
  const count = (kind: NodeKind) => g.nodes.filter((n) => n.kind === kind).length;
  const byConfidence = { declared: 0, observed: 0, lexical: 0, inferred: 0 };
  for (const e of g.edges) byConfidence[e.confidence]++;
  return {
    sites: count("site"),
    ops: count("op"),
    params: count("param"),
    fields: count("field"),
    domains: count("domain"),
    topics: count("topic"),
    nodes: g.nodes.length,
    edges: g.edges.length,
    byConfidence,
  };
}

interface Step {
  to: string;
  weight: number;
  edge: GraphEdge;
}
interface Index {
  byId: Map<string, GraphNode>;
  out: Map<string, Step[]>;
  outSum: Map<string, number>;
  siteOps: Map<string, string[]>;
  /** every id an edge names, by position: what traversal keeps its scores in */
  ids: string[];
  at: Map<string, number>;
  /**
   * `out` in its own order, by position: node k of the walk is `walkFrom[k]` with total `walkTotal[k]`,
   * and its steps are `walkStart[k]` up to `walkStart[k + 1]` of `stepTo`, `stepWeight` and `stepEdge`
   */
  walkFrom: Int32Array;
  walkTotal: Float64Array;
  walkStart: Int32Array;
  stepTo: Int32Array;
  stepWeight: Float64Array;
  stepEdge: GraphEdge[];
}
const indexes = new WeakMap<Graph, Index>();

function indexOf(g: Graph): Index {
  const had = indexes.get(g);
  if (had) return had;
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const out = new Map<string, Step[]>();
  const outSum = new Map<string, number>();
  const add = (from: string, step: Step) => {
    const list = out.get(from);
    if (list) list.push(step);
    else out.set(from, [step]);
    outSum.set(from, (outSum.get(from) ?? 0) + step.weight);
  };
  // Every edge is walked both ways: forward at full weight, backward at BACK. That is what lets a
  // question seed a field ("rating") or a topic ("book") and reach the ops that carry it.
  for (const e of g.edges) {
    add(e.from, { to: e.to, weight: e.weight, edge: e });
    add(e.to, { to: e.from, weight: e.weight * BACK, edge: e });
  }
  const siteOps = new Map<string, string[]>();
  for (const e of g.edges) {
    if (e.kind !== "has_op") continue;
    const list = siteOps.get(e.from);
    if (list) list.push(e.to);
    else siteOps.set(e.from, [e.to]);
  }
  const ids: string[] = [];
  const at = new Map<string, number>();
  const pos = (id: string) => {
    let i = at.get(id);
    if (i === undefined) {
      i = ids.length;
      ids.push(id);
      at.set(id, i);
    }
    return i;
  };
  const walkFrom = new Int32Array(out.size);
  const walkTotal = new Float64Array(out.size);
  const walkStart = new Int32Array(out.size + 1);
  const stepTo = new Int32Array(g.edges.length * 2);
  const stepWeight = new Float64Array(g.edges.length * 2);
  const stepEdge: GraphEdge[] = [];
  let k = 0;
  let j = 0;
  for (const [from, steps] of out) {
    walkFrom[k] = pos(from);
    walkTotal[k] = outSum.get(from) || 1;
    walkStart[k] = j;
    for (const s of steps) {
      stepTo[j] = pos(s.to);
      stepWeight[j] = s.weight;
      stepEdge.push(s.edge);
      j++;
    }
    k++;
  }
  walkStart[k] = j;
  const index = { byId, out, outSum, siteOps, ids, at, walkFrom, walkTotal, walkStart, stepTo, stepWeight, stepEdge };
  indexes.set(g, index);
  return index;
}

const BACK = 0.7;
const DAMP = 0.55;
const HOPS = 2;

/** Action words name the machinery, not a capability: alone they must not choose a site. */
const ACTION = new Set(
  "search list get find fetch read show top best all one video videos article articles item items detail details info page data result results".split(
    " ",
  ),
);

interface Seed {
  /** what the query itself matched, before any traversal */
  score: Map<string, number>;
  why: Map<string, string[]>;
  /** the query words each node matched, for the coverage bonus */
  words: Map<string, Set<string>>;
  /** the words matched in a node's own name (a site's, an op's signature, a param, a field, a topic) */
  names: Map<string, Set<string>>;
}

/** Domain suffixes and web words: a query that is a URL should not match every "something.com". */
const WEB = new Set("com org net www co io ai app dev uk de fr jp cn".split(" "));

/** A node's words, split once per graph: a query otherwise re-tokenizes every label and description. */
interface Tokens {
  /** an op's signature or a field's name (opWords), or a site's or param's name (words) */
  label: string[];
  title: string[];
  about: string[];
  /** an op's site name (words): a word the op shares with it says where the op lives */
  site: string[];
}
const tokens = new WeakMap<Graph, Map<string, Tokens>>();

function tokensOf(g: Graph, n: GraphNode): Tokens {
  let all = tokens.get(g);
  if (!all) {
    all = new Map();
    tokens.set(g, all);
  }
  let t = all.get(n.id);
  if (t) return t;
  const signature = n.kind === "op" || n.kind === "field";
  t = {
    label: signature ? opWords(n.label) : words(n.label),
    title: n.title ? words(n.title) : [],
    about: words(n.description ?? ""),
    site: n.kind === "op" ? words(n.site ?? "") : [],
  };
  all.set(n.id, t);
  return t;
}

/**
 * Per graph, which nodes (by position in `nodes`) carry each distinct word of their own label or
 * description, and which topic and domain nodes carry each label. A query then tests every distinct
 * word once, not every node's words, and scores only the nodes a word reaches.
 */
interface Vocab {
  words: Map<string, number[]>;
  topics: Map<string, number[]>;
  domains: Map<string, number[]>;
}
const vocabs = new WeakMap<Graph, Vocab>();

function vocabOf(g: Graph): Vocab {
  const had = vocabs.get(g);
  if (had) return had;
  const v: Vocab = { words: new Map(), topics: new Map(), domains: new Map() };
  const add = (map: Map<string, number[]>, key: string, i: number) => {
    const list = map.get(key);
    if (!list) map.set(key, [i]);
    else if (list.at(-1) !== i) list.push(i);
  };
  for (const [i, n] of g.nodes.entries()) {
    if (n.kind === "topic") add(v.topics, n.label, i);
    else if (n.kind === "domain") add(v.domains, n.label, i);
    else {
      const { label, about } = tokensOf(g, n);
      for (const w of label) add(v.words, w, i);
      for (const w of about) add(v.words, w, i);
    }
  }
  vocabs.set(g, v);
  return v;
}

/** Query words into node scores: the same lexical rules the shared catalog uses, per node kind. */
function seedOf(g: Graph, query: string): Seed {
  const score = new Map<string, number>();
  const why = new Map<string, string[]>();
  const wordsOf = new Map<string, Set<string>>();
  const namesOf = new Map<string, Set<string>>();
  const domain = domainOf(query);
  const qwords = [...new Set([...words(query), ...opWords(query)])].filter((w) => !WEB.has(w));
  if (!qwords.length && !domain) return { score, why, words: wordsOf, names: namesOf };

  const bump = (id: string, value: number, reason: string, word: string, named = false) => {
    if (value <= 0) return;
    score.set(id, Math.min(40, (score.get(id) ?? 0) + value));
    const list = why.get(id);
    if (list) list.push(reason);
    else why.set(id, [reason]);
    const set = wordsOf.get(id);
    if (set) set.add(word);
    else wordsOf.set(id, new Set([word]));
    if (!named) return;
    const names = namesOf.get(id);
    if (names) names.add(word);
    else namesOf.set(id, new Set([word]));
  };
  const weight = (w: string) => (ACTION.has(w) ? 0.35 : 1);

  // Each query word against the distinct words once: the words containing it (itself included) are
  // what `hit` asks of a node's list, and only nodes holding one of them, or a topic or domain the
  // query names, can score. They are scored in the graph's order, as every node was.
  const vocab = vocabOf(g);
  const contains = new Map<string, (x: string) => boolean>();
  const reached = new Set<number>();
  for (const w of qwords) {
    const within = new Set<string>();
    for (const [x, at] of vocab.words) {
      if (!x.includes(w)) continue;
      within.add(x);
      for (const i of at) reached.add(i);
    }
    contains.set(w, (x) => within.has(x));
    for (const i of vocab.topics.get(w) ?? []) reached.add(i);
  }
  if (domain) for (const i of vocab.domains.get(domain) ?? []) reached.add(i);

  for (const i of [...reached].sort((a, b) => a - b)) {
    const n = g.nodes[i]!;
    if (n.kind === "domain") {
      if (domain && n.label === domain) bump(n.id, 100, `domain ${domain}`, domain, true);
      continue;
    }
    if (n.kind === "topic") {
      for (const w of qwords) if (w === n.label) bump(n.id, 4, `topic ${w}`, w, true);
      continue;
    }
    const { label, about, site } = tokensOf(g, n);
    for (const w of qwords) {
      const k = weight(w);
      const c = contains.get(w)!;
      if (n.kind === "site") {
        bump(n.id, hit(w, label, 12, 6, 5, c), `${w} in the site's name`, w, true);
        bump(n.id, k * hit(w, about, 3, 1, 5, c), `${w} in the site's description`, w);
      } else if (n.kind === "op") {
        bump(n.id, k * hit(w, label, 6, 2.5, 5, c), `${w} in ${n.label}`, w, true);
        // An op's own description is its text too, but a word it shares with the site's name says
        // where it lives, not what it does: that is not a capability match.
        const own = hit(w, about, 2, 0.8, 5, c);
        bump(n.id, k * own, `${w} in ${n.label}'s description`, w, own > 0 && !site.includes(w));
      } else if (n.kind === "param") {
        bump(n.id, hit(w, label, 2.5, 1, 5, c), `${w} is an arg of ${n.site}/${n.op}`, w, true);
      } else if (n.kind === "field") {
        bump(n.id, hit(w, label, 2.5, 1, 5, c), `${w} is a field of ${n.label}`, w, true);
      }
    }
  }
  return { score, why, words: wordsOf, names: namesOf };
}

export interface ContextOptions {
  /** characters of rendered text the answer may take (default 1600) */
  budget?: number;
  /** how many sites to show (default 4) */
  sites?: number;
  /** how many operations per site (default 3) */
  ops?: number;
  /** rank only this site (a question that already names one) */
  onlySite?: string;
  /** sites whose writes must not be offered (the caller's write policy), applied before ranking */
  hideWrite?: (site: string) => boolean;
}

/** The catalog as a compact, ranked answer: the sites and operations a question reaches, in budget. */
export function queryContext(g: Graph, query: string, o: ContextOptions = {}): Context {
  const budget = Math.max(200, Math.min(20_000, o.budget ?? 1600));
  const maxSites = Math.max(1, Math.min(20, o.sites ?? 4));
  const maxOps = Math.max(1, Math.min(20, o.ops ?? 3));
  const index = indexOf(g);
  const seed = seedOf(g, query);
  const { score, why } = seed;
  const own = new Map(score);
  const qwords = new Set([...words(query), ...opWords(query)].filter((w) => !WEB.has(w)));
  // A query of only action words has no capability to miss: the relaxed pass is for that case alone.
  const actionOnly = [...qwords].every((w) => ACTION.has(w));
  const hasCapability = !actionOnly;

  // Traverse: each node passes its score along its edges, a hub's share split by its degree. Scores
  // are kept by position for the walk, which visits nodes and edges in `index.out`'s order and adds
  // each node's shares in that order, so every sum is the same as one kept by id.
  const n = index.ids.length;
  const current = new Float64Array(n);
  for (const [id, v] of score) {
    const i = index.at.get(id);
    if (i !== undefined) current[i] = v;
  }
  const predFrom = new Int32Array(n).fill(-1);
  const predWeight = new Float64Array(n);
  const predEdge: GraphEdge[] = [];
  for (let hop = 0; hop < HOPS; hop++) {
    const delta = new Float64Array(n);
    const reached: number[] = [];
    for (let k = 0; k < index.walkFrom.length; k++) {
      const from = index.walkFrom[k]!;
      const s = current[from]!;
      if (s <= 0) continue;
      const total = index.walkTotal[k]!;
      for (let j = index.walkStart[k]!; j < index.walkStart[k + 1]!; j++) {
        const to = index.stepTo[j]!;
        const value = (s * index.stepWeight[j]!) / total;
        if (value <= 0) continue;
        if (delta[to] === 0) reached.push(to);
        delta[to]! += value;
        if (predFrom[to]! < 0 || value > predWeight[to]!) {
          predFrom[to] = from;
          predWeight[to] = value;
          predEdge[to] = index.stepEdge[j]!;
        }
      }
    }
    for (const i of reached) {
      const id = index.ids[i]!;
      const next = (score.get(id) ?? 0) + DAMP * delta[i]!;
      score.set(id, next);
      current[i] = next;
    }
  }
  const pred = new Map<string, { from: string; weight: number; edge: GraphEdge }>();
  for (let i = 0; i < n; i++)
    if (predFrom[i]! >= 0)
      pred.set(index.ids[i]!, { from: index.ids[predFrom[i]!]!, weight: predWeight[i]!, edge: predEdge[i]! });

  const label = (id: string) => index.byId.get(id)?.label ?? id.replace(/^[a-z]+:/, "");
  // An op reached in one step from a word the query itself matched (its field, param, topic or domain)
  // is a direct answer, not a traversal guess.
  const touched = new Set<string>();
  for (const from of own.keys()) {
    const kind = index.byId.get(from)?.kind;
    if (kind !== "field" && kind !== "param" && kind !== "topic" && kind !== "domain") continue;
    for (const step of index.out.get(from) ?? []) if (index.byId.get(step.to)?.kind === "op") touched.add(step.to);
  }
  const via = (id: string) => {
    const p = pred.get(id);
    return p ? `via ${label(p.from)} (${p.edge.kind}, ${p.edge.confidence})` : "via the catalog";
  };
  const whyOf = (id: string) => {
    const seeded = why.get(id);
    return seeded?.length ? seeded.slice(0, 3) : [via(id)];
  };
  // A site that answers more of the query's words is the better answer: one word in a site's name
  // must not outrank a site whose own operations cover the whole question.
  const coverage = (ids: string[]) => {
    const covered = new Set<string>();
    for (const id of ids) for (const w of seed.words.get(id) ?? []) covered.add(w);
    return Math.max(1, Math.min(qwords.size, covered.size));
  };

  const realSeed = (id: string) =>
    touched.has(id) || ((own.get(id) ?? 0) >= 0.8 && [...(seed.names.get(id) ?? [])].some((w) => !ACTION.has(w)));
  /** Two capability words in a site's own text describe a task even when its op names are generic. */
  const described = (id: string) => [...(seed.words.get(id) ?? [])].filter((w) => !ACTION.has(w)).length >= 2;
  // A query can identify a site with one of its own words and still name an op ("airbnb search"):
  // whole-name identity selects the site's list; any own word makes an exactly named op eligible.
  const identifiedSites = new Set<string>();
  const namedSites = new Set<string>();
  const namedOps = new Set<string>();
  for (const [id, n] of index.byId) {
    if (n.kind === "site") {
      const t = tokensOf(g, n);
      const name = new Set([...t.label, ...t.title]);
      if ([...name].some((w) => qwords.has(w) && !ACTION.has(w))) identifiedSites.add(id);
      if (name.size && [...name].every((w) => qwords.has(w))) namedSites.add(id);
    } else if (n.kind === "op") {
      const sig = tokensOf(g, n).label;
      if (sig.length && sig.every((w) => qwords.has(w))) namedOps.add(id);
    }
  }
  // An exact domain seeds a domain node, whose score is capped like every other seed: keep the match
  // itself, not a score threshold, as the site's exact-match signal.
  const exactDomains = new Set(
    [...why]
      .filter(([id, reasons]) => index.byId.get(id)?.kind === "domain" && reasons.some((r) => r.startsWith("domain ")))
      .map(([id]) => id),
  );
  const atDomain = (sid: string) =>
    (index.out.get(sid) ?? []).some((step) => exactDomains.has(step.to) && index.byId.get(step.to)?.kind === "domain");

  const ranked: {
    site: string;
    node: GraphNode;
    score: number;
    strong: boolean;
    ops: { id: string; score: number }[];
  }[] = [];
  for (const [sid, opIds] of index.siteOps) {
    const n = index.byId.get(sid);
    if (!n) continue;
    const ops = opIds
      .filter((id) => {
        const op = index.byId.get(id);
        return !!op && (!op.write || !o.hideWrite?.(op.site ?? ""));
      })
      .map((id) => ({ id, score: score.get(id) ?? 0 }))
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    if (!ops.length) continue;
    const top = ops[0]?.score ?? 0;
    const top3 = ops.slice(0, 3).reduce((sum, x) => sum + x.score, 0);
    const base = (score.get(sid) ?? 0) + 0.9 * top + 0.25 * top3;
    const covered = coverage([sid, ...ops.slice(0, 3).map((x) => x.id)]);
    const total = base * (1 + 0.6 * (covered - 1));
    const t = tokensOf(g, n);
    const names = new Set([...t.label, ...t.title]);
    // The site itself is the answer when its domain was asked for or the query is its whole name:
    // then every op it has is a fair candidate. One word in its name is not enough: its ops must
    // still match the query on their own.
    const strong = atDomain(sid) || (qwords.size > 0 && [...qwords].every((w) => names.has(w)));
    if (total > 0) ranked.push({ site: n.label, node: n, score: total, strong, ops });
  }
  ranked.sort((a, b) => b.score - a.score || a.site.localeCompare(b.site));
  // `onlySite` confines the answer, not the graph: other sites are still available as `also`.
  const wanted = o.onlySite ? ranked.filter((r) => r.site === o.onlySite) : ranked;
  const topScore = wanted[0]?.ops[0]?.score ?? 0;
  const floor = topScore * 0.15;
  const buildSites = (relaxed: boolean): ContextSite[] => {
    const out: ContextSite[] = [];
    for (const r of wanted.slice(0, maxSites)) {
      // A directly named op survives a small budget even when another op scores higher.
      const namedCount = r.ops.filter((x) => namedOps.has(x.id)).length;
      // An action word alone is not a capability: when the question has a real task word, the site
      // or one of its operations must have matched a non-action word, directly or through a field,
      // arg, topic or domain, before any op here is offered.
      if (hasCapability && !r.strong && !identifiedSites.has(r.node.id)) {
        const namedWord = (id: string) => [...(seed.names.get(id) ?? [])].some((w) => !ACTION.has(w));
        const linked = (id: string) =>
          (index.out.get(id) ?? []).some((step) => {
            const kind = index.byId.get(step.to)?.kind;
            return kind && kind !== "site" && kind !== "op" && namedWord(step.to);
          });
        const matched =
          namedWord(r.node.id) ||
          [...(seed.words.get(r.node.id) ?? [])].some((w) => !ACTION.has(w)) ||
          linked(r.node.id) ||
          r.ops.some((x) => namedWord(x.id) || linked(x.id));
        if (!matched) continue;
      }
      const eligible = r.ops
        .filter((x) => {
          if (r.strong || (identifiedSites.has(r.node.id) && namedOps.has(x.id))) return true;
          if (x.score <= 0 || x.score < floor) return false;
          return realSeed(x.id) || relaxed || described(r.node.id);
        })
        .sort(
          (a, b) =>
            Number(namedOps.has(b.id)) - Number(namedOps.has(a.id)) || b.score - a.score || a.id.localeCompare(b.id),
        );
      // If no operation matches, a fully named site can still offer its ranked list.
      const candidates = eligible.length || !namedSites.has(r.node.id) ? eligible : r.ops;
      const ops = candidates
        .slice(0, maxOps)
        .map((x) => {
          const view = opView(index, x.id, x.score, whyOf(x.id));
          return view ? { ...view, ...(namedOps.has(x.id) ? { named: true as const } : {}) } : undefined;
        })
        .filter((x): x is ContextOp => !!x);
      if (!ops.length) continue;
      const seeded = why.get(r.node.id);
      out.push({
        site: r.site,
        ...(r.node.title ? { title: r.node.title } : {}),
        score: round(r.score),
        confidence: r.strong ? "exact" : seeded?.length ? "lexical" : "inferred",
        why: whyOf(r.node.id),
        ...(namedSites.has(r.node.id) || atDomain(r.node.id) ? { named: true as const } : {}),
        opCount: candidates.length,
        namedOpCount: namedCount,
        ops,
      });
    }
    return out;
  };
  // The relaxed pass is only for queries with no capability word: a word like "search" must not
  // turn an unrelated operation into an answer when the real capability did not match at all.
  const strict = buildSites(false);
  const sites = strict.length ? strict : actionOnly ? buildSites(true) : [];

  // Neighbours from other sites, only when the op matched the query itself (a field hub reaching it
  // is a guess, not a match) and is close to the top.
  const shown = new Set(sites.map((s) => s.site));
  const also: ContextAlso[] = [];
  for (const r of ranked) {
    if (shown.has(r.site)) continue;
    const best = r.ops.find((x) => realSeed(x.id) && x.score >= topScore * 0.5);
    if (!best) continue;
    const n = index.byId.get(best.id);
    if (!n?.op) continue;
    also.push({ site: r.site, op: n.op, score: round(best.score), via: via(best.id) });
  }
  also.sort((a, b) => b.score - a.score || a.site.localeCompare(b.site));

  const context: Context = {
    query,
    sites,
    also: also.slice(0, 3),
    truncated: false,
    chars: 0,
    stats: { nodes: g.nodes.length, edges: g.edges.length },
  };
  context.chars = renderContext(context).length;
  while (context.chars > budget && context.sites.length) {
    const last = context.sites[context.sites.length - 1]!;
    if (last.ops.length > 1) last.ops.pop();
    else context.sites.pop();
    context.truncated = true;
    context.chars = renderContext(context).length;
  }
  if (context.chars > budget && context.also.length) {
    context.also = [];
    context.chars = renderContext(context).length;
  }
  return context;
}

function opView(index: Index, id: string, score: number, why: string[]): ContextOp | undefined {
  const n = index.byId.get(id);
  if (!n?.op || !n.site) return undefined;
  const facts = opFacts(index, n.site, n.op);
  return {
    op: n.op,
    score: round(score),
    why,
    args: facts.args,
    returns: facts.returns,
    ...(n.write ? { write: true as const } : {}),
    ...(n.login ? { login: true as const } : {}),
    ...(n.paging ? { pages: true as const } : {}),
    ...(n.tier ? { tier: n.tier } : {}),
  };
}

const opCache = new WeakMap<Index, Map<string, { args: ContextArg[]; returns: string[] }>>();

/** An op's args and returned fields, read once from the graph's own nodes (never from a call). */
function opFacts(index: Index, site: string, op: string) {
  let cache = opCache.get(index);
  if (!cache) {
    cache = new Map();
    opCache.set(index, cache);
  }
  const key = `${site}/${op}`;
  const had = cache.get(key);
  if (had) return had;
  const id = opId(site, op);
  const args: ContextArg[] = [];
  const returns: string[] = [];
  for (const step of index.out.get(id) ?? []) {
    const n = index.byId.get(step.to);
    if (!n) continue;
    if (n.kind === "param") {
      args.push({ name: n.label, required: !!n.required, ...(n.type ? { type: n.type } : {}) });
    } else if (n.kind === "field" && step.edge.from === id) returns.push(step.edge.key ?? n.label);
  }
  args.sort((a, b) => Number(b.required) - Number(a.required) || a.name.localeCompare(b.name));
  returns.sort((a, b) => a.localeCompare(b));
  const value = { args, returns };
  cache.set(key, value);
  return value;
}

const round = (n: number) => Math.round(n * 100) / 100;

/** The compact text a model reads: one line per site, one per op, then cross-site neighbours. */
export function renderContext(c: Context): string {
  const lines: string[] = [];
  for (const s of c.sites) {
    const title = s.title && s.title !== s.site ? ` (${cut(s.title, 60)})` : "";
    lines.push(`${s.site}${title} — ${s.confidence}${s.why.length ? `: ${s.why.slice(0, 2).join("; ")}` : ""}`);
    for (const o of s.ops) {
      const args = o.args.map((a) => (a.required ? a.name : `${a.name}?`)).join(", ");
      const returns = o.returns.length ? ` -> ${o.returns.slice(0, 6).join(", ")}` : "";
      const marks = [o.write ? "write" : "read", o.login ? "login" : "", o.pages ? "pages" : ""].filter(Boolean);
      lines.push(`  ${o.op}(${args})${returns} [${marks.join(",")}]`);
    }
  }
  if (c.also.length) lines.push(`also: ${c.also.map((a) => `${a.site}/${a.op} (${a.via})`).join("; ")}`);
  return lines.join("\n");
}
