/**
 * The catalog as a graph on disk: built once from the installed specs, reused while they do not
 * change, and queried by `queryContext`. This is the only module that reads specs for the graph; the
 * graph itself (`graph.ts`) is pure, so the registry service can import it without a file system.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  buildGraph,
  type Context,
  type EdgeConfidence,
  type EdgeKind,
  type Graph,
  type GraphEdge,
  graphStats,
  queryContext,
  renderContext,
} from "./graph.js";
import { ensureDir, home, readJson, writePrivate } from "./session.js";
import { bundledDir, listResolved, registryDir, userSitesDir } from "./store.js";

/** The file's format: 3 writes each edge as a tuple of node positions (`Saved`). */
const VERSION = 3;

export const graphFile = () => join(home(), "graph.json");

let printed: { at: number; root: string; value: string } | undefined;

/**
 * What the graph was built from: every spec file's path, size and modification time. Cheap (a stat
 * per spec, no parsing), so a change on disk is noticed without rebuilding on every call; held for a
 * second, since a burst of questions does not need the same 115 stats each time.
 */
export function specFingerprint(): string {
  const root = home();
  const now = Date.now();
  if (printed && printed.root === root && now - printed.at < 1000) return printed.value;
  const hash = createHash("sha256");
  let files = 0;
  for (const dir of [userSitesDir(), registryDir(), bundledDir()]) {
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith(".json")) continue;
      const path = join(dir, file);
      try {
        const st = statSync(path);
        hash.update(`${path}:${st.size}:${st.mtimeMs}\n`);
        files++;
      } catch {
        // a file removed between the listing and the stat changes nothing worth a rebuild
      }
    }
  }
  const value = `${VERSION}:${files}:${hash.digest("hex").slice(0, 32)}`;
  printed = { at: now, root, value };
  return value;
}

const KINDS: readonly EdgeKind[] = ["has_op", "takes", "returns", "links_to", "at_domain", "alias_of", "mentions"];
const CONFIDENCES: readonly EdgeConfidence[] = ["declared", "observed", "lexical", "inferred"];

/**
 * An edge on disk: its ends as positions in `nodes` (an id no node has stays a string), its kind
 * and confidence as positions in KINDS and CONFIDENCES, then its weight and any key. Node ids are
 * long and every edge repeats two of them, so this is most of the file.
 */
type SavedEdge = [
  from: number | string,
  to: number | string,
  kind: number,
  confidence: number,
  weight: number,
  key?: string,
];

interface Saved extends Omit<Graph, "version" | "edges"> {
  version: typeof VERSION;
  edges: SavedEdge[];
}

export function toSaved(g: Graph): Saved {
  const at = new Map(g.nodes.map((n, i) => [n.id, i]));
  return {
    version: VERSION,
    fingerprint: g.fingerprint,
    builtAt: g.builtAt,
    nodes: g.nodes,
    edges: g.edges.map((e) => {
      const t: SavedEdge = [
        at.get(e.from) ?? e.from,
        at.get(e.to) ?? e.to,
        KINDS.indexOf(e.kind),
        CONFIDENCES.indexOf(e.confidence),
        e.weight,
      ];
      if (e.key !== undefined) t.push(e.key);
      return t;
    }),
  };
}

/** The graph a saved file holds; throws on anything `toSaved` would not have written. */
const NODE_KINDS = new Set(["site", "op", "param", "field", "domain", "topic"]);
/** A node `toSaved` would not have written: exactly the fields `buildGraph` writes, nothing else trusted. */
function validNode(n: unknown): boolean {
  if (!n || typeof n !== "object") return false;
  const o = n as Record<string, unknown>;
  return (
    typeof o.id === "string" &&
    o.id.length > 0 &&
    typeof o.kind === "string" &&
    NODE_KINDS.has(o.kind) &&
    typeof o.label === "string"
  );
}
export function fromSaved(s: Saved): Graph {
  if (!Array.isArray(s.nodes) || s.nodes.some((n) => !validNode(n))) throw new Error("a node is malformed");
  const end = (v: unknown) => {
    if (typeof v === "string") return v;
    const id = typeof v === "number" ? s.nodes[v]?.id : undefined;
    if (typeof id !== "string") throw new Error("an edge names no node");
    return id;
  };
  const edges = s.edges.map((t): GraphEdge => {
    if (!Array.isArray(t)) throw new Error("an edge is not a tuple");
    const kind = KINDS[t[2]];
    const confidence = CONFIDENCES[t[3]];
    if (!kind || !confidence || typeof t[4] !== "number") throw new Error("an edge is malformed");
    return {
      from: end(t[0]),
      to: end(t[1]),
      kind,
      confidence,
      weight: t[4],
      ...(t.length > 5 ? { key: String(t[5]) } : {}),
    };
  });
  return { version: 2, fingerprint: s.fingerprint, builtAt: s.builtAt, nodes: s.nodes, edges };
}

let memo: { root: string; fingerprint: string; graph: Graph } | undefined;

/** Forget the in-process copy (a test's own home, or a spec saved in this process). */
export function resetGraph(): void {
  memo = undefined;
  printed = undefined;
}

export interface LoadedGraph {
  graph: Graph;
  /** the graph came from memory or the file, not from parsing every spec */
  cached: boolean;
  loadMs: number;
}

/**
 * The graph of the installed sites: memory, then the cached file if the specs are unchanged, then a
 * build from the specs. A cached file that cannot be read is rebuilt, never fatal.
 */
export function getGraph(o: { force?: boolean } = {}): LoadedGraph {
  const started = performance.now();
  const fingerprint = specFingerprint();
  if (!o.force && memo?.root === home() && memo.fingerprint === fingerprint) {
    return { graph: memo.graph, cached: true, loadMs: performance.now() - started };
  }
  const file = graphFile();
  if (!o.force && existsSync(file)) {
    try {
      const saved = readJson<Saved | undefined>(file, undefined);
      if (
        saved?.version === VERSION &&
        saved.fingerprint === fingerprint &&
        Array.isArray(saved.nodes) &&
        Array.isArray(saved.edges)
      ) {
        const graph = fromSaved(saved);
        memo = { root: home(), fingerprint, graph };
        return { graph, cached: true, loadMs: performance.now() - started };
      }
    } catch {
      // a corrupt cache is a cache miss
    }
  }
  // one unreadable spec leaves the rest of the catalog usable, as `list_sites` does
  const sites = listResolved().flatMap((l) => ("resolved" in l ? [l.resolved.site] : []));
  const graph = buildGraph(sites, fingerprint);
  try {
    ensureDir(home());
    writePrivate(file, JSON.stringify(toSaved(graph)));
  } catch {
    // a read-only home still answers: the graph lives in memory for this process
  }
  memo = { root: home(), fingerprint, graph };
  return { graph, cached: false, loadMs: performance.now() - started };
}

export interface ContextAnswer extends Context {
  text: string;
  stats: Context["stats"] & {
    loadMs: number;
    queryMs: number;
    cached: boolean;
    graph: ReturnType<typeof graphStats>;
  };
}

/** What `context` and find_context both say of an answer; each adds the query as it shows it, and its own `next`. */
export function contextSaid(c: ContextAnswer) {
  const { nodes, edges, loadMs, queryMs, cached } = c.stats;
  return {
    text: c.text,
    sites: c.sites,
    also: c.also,
    ...(c.truncated ? { truncated: "budget" } : {}),
    stats: { nodes, edges, loadMs, queryMs, cached, chars: c.chars },
  };
}

/** The best site and op of an answer, and whether the query named the site and none of its several ops. */
export function contextTop(c: ContextAnswer) {
  const top = c.sites[0];
  const op = top?.ops.find((x) => x.named) ?? top?.ops[0];
  // The graph counts directly named ops before the budget trims the list, so a site-only question
  // does not start recommending a single op just because that op survived rendering.
  const namedCount = top ? (top.namedOpCount ?? (top.ops.some((x) => x.named) ? 1 : 0)) : 0;
  const siteOnly = !!top && !!top.named && namedCount === 0 && (top.opCount ?? top.ops.length) > 1;
  return { top, op, siteOnly };
}

/** A question to a ranked, budgeted slice of the catalog, with the text a model reads. */
export function contextOf(
  query: string,
  o: { budget?: number; sites?: number; ops?: number; site?: string; hideWrite?: (site: string) => boolean } = {},
): ContextAnswer {
  const loaded = getGraph();
  const started = performance.now();
  const c = queryContext(loaded.graph, query, {
    ...(o.budget !== undefined ? { budget: o.budget } : {}),
    ...(o.sites !== undefined ? { sites: o.sites } : {}),
    ...(o.ops !== undefined ? { ops: o.ops } : {}),
    ...(o.site ? { onlySite: o.site } : {}),
    ...(o.hideWrite ? { hideWrite: o.hideWrite } : {}),
  });
  const queryMs = performance.now() - started;
  return {
    ...c,
    text: renderContext(c),
    stats: {
      ...c.stats,
      loadMs: Math.round(loaded.loadMs * 10) / 10,
      queryMs: Math.round(queryMs * 10) / 10,
      cached: loaded.cached,
      graph: graphStats(loaded.graph),
    },
  };
}
