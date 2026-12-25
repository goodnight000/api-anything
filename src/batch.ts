/** Bounded, ordered reads. Every attempt uses call()'s pacing, cool-downs and tier ladder. */
import * as z from "zod";
import { type CallOptions, type CallResult, call, readsTogether } from "./execute.js";
import { FILTER_OPS } from "./filter.js";
import type { ResultView } from "./results.js";

export const BATCH_MAX = 200;
export const BATCH_CONCURRENCY = 4;
/** The most signed-out reads of one site a batch runs at once: as many connections as a browser opens to a host. */
export const SITE_WIDTH = 6;
export const BatchItemSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  site: z.string().min(1),
  op: z.string().min(1),
  args: z.record(z.string(), z.unknown()).optional(),
  /** shapes this item's answer, as call_operation's view: checked by call() */
  view: z
    .object({
      where: z
        .array(
          z.object({
            field: z.union([z.string(), z.array(z.string())]),
            op: z.string().describe(FILTER_OPS.join(", ")),
            value: z.unknown().optional(),
          }),
        )
        .optional(),
      sort: z.string().optional(),
      limit: z.number().optional(),
      fields: z.array(z.string()).optional(),
      maxChars: z.number().optional(),
    })
    .optional(),
});
export type BatchItem = Omit<z.infer<typeof BatchItemSchema>, "view"> & { view?: ResultView };
export type BatchResult = CallResult & { id: string | number; site: string; op: string };

export interface BatchOptions
  extends Pick<
    CallOptions,
    | "fetchImpl"
    | "maxTier"
    | "timeoutMs"
    | "maxAgeMs"
    | "changes"
    | "changesOnly"
    | "watch"
    | "minIntervalMs"
    | "filesDir"
  > {
  /** How many different sites run at once: default 1; at most 4. */
  concurrency?: number;
  /** How many signed-out reads of one site run at once (`readsTogether`), `minIntervalMs` unset: default 1; at most 6. */
  siteWidth?: number;
  /** whether item `index` is one value of an `each`: its record is a row to `view.where` (each.ts) */
  oneRow?: (index: number) => boolean;
  /** Default 200; may only lower the cap. The whole batch is checked before any call. */
  maxItems?: number;
}

const input = (reason: string): CallResult => ({
  ok: false,
  class: "input",
  reason,
  ms: 0,
  retry: "after_fix",
  next: "fix or remove this item before submitting another read batch",
  nextCall: { action: "fix_args" },
});

/** No args or unrecognized fields are copied into a result, even for a malformed item. */
function identity(value: unknown, index: number): Pick<BatchResult, "id" | "site" | "op"> {
  const v = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    id: typeof v.id === "string" || (typeof v.id === "number" && Number.isFinite(v.id)) ? v.id : index + 1,
    site: typeof v.site === "string" ? v.site : "",
    op: typeof v.op === "string" ? v.op : "",
  };
}

/**
 * Yield one result per item, in input order; absent ids are 1-based positions. Invalid items fail
 * individually. Invalid bounds or an oversized batch throw before sending anything. Stopping
 * iteration starts no more calls, but lets those already running finish.
 */
export async function* callReads(items: readonly BatchItem[], opts: BatchOptions = {}): AsyncGenerator<BatchResult> {
  const { concurrency = 1, maxItems = BATCH_MAX } = opts;
  const siteWidth = Math.min(SITE_WIDTH, Math.max(1, Math.trunc(opts.siteWidth ?? 1) || 1));
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > BATCH_CONCURRENCY)
    throw new Error(`batch concurrency must be an integer from 1 to ${BATCH_CONCURRENCY}`);
  if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > BATCH_MAX)
    throw new Error(`batch maxItems must be an integer from 1 to ${BATCH_MAX}`);
  if (!Array.isArray(items) || items.length > maxItems)
    throw new Error(`batch must be an array of at most ${maxItems} items`);

  const pending = Array.from(items, (value, index) => ({
    ...identity(value, index),
    parsed: BatchItemSchema.safeParse(value),
    index,
  }));
  const count = pending.length;
  const run = async (item: (typeof pending)[number]): Promise<BatchResult> => {
    const { id, site, op, parsed } = item;
    if (!parsed.success)
      return { id, site, op, ...input("expected {id?: string or number, site, op, args?: object, view?: object}") };
    try {
      // Whitelist options: a JS caller's allowWrites or force cannot escape the bounds.
      const r = await call(site, op, parsed.data.args ?? {}, {
        fetchImpl: opts.fetchImpl,
        maxTier: opts.maxTier,
        timeoutMs: opts.timeoutMs,
        maxAgeMs: opts.maxAgeMs,
        changes: opts.changes,
        changesOnly: opts.changesOnly,
        watch: opts.watch,
        minIntervalMs: opts.minIntervalMs,
        filesDir: opts.filesDir,
        ...(parsed.data.view
          ? { view: { ...(parsed.data.view as ResultView), ...(opts.oneRow?.(item.index) ? { oneRow: true } : {}) } }
          : {}),
        allowWrites: false,
      });
      return {
        id,
        site,
        op,
        ...(r.class === "refused" ? { ...input("writes are not batched"), write: "not_sent" as const, ms: r.ms } : r),
      };
    } catch {
      // An unexpected local exception may quote args or a session value. Never print its text.
      return {
        id,
        site,
        op,
        ok: false,
        class: "error",
        ms: 0,
        reason: "batch item failed unexpectedly; nothing else in the batch was stopped",
        retry: "after_fix",
        next: "check the local spec and session before retrying this read",
        nextCall: { action: "report" },
      };
    }
  };

  // Case variants resolve to the same store key.
  const siteOf = (item: { site: string }) => item.site.toLowerCase();
  const together = new Map<string, boolean>();
  const mayOverlap = (item: { site: string; op: string }): boolean => {
    if (opts.minIntervalMs !== undefined || siteWidth < 2) return false;
    const key = JSON.stringify([siteOf(item), item.op]);
    if (!together.has(key)) together.set(key, readsTogether(item.site, item.op));
    return together.get(key)!;
  };
  /** the calls a site has running, and whether they are all ones that may overlap */
  const active = new Map<string, { calls: number; overlap: boolean }>();
  /** sites that refused a call: the rest of theirs go one at a time, so each sees the cool-down the last one set */
  const oneAtATime = new Set<string>();
  const startable = (item: { site: string; op: string }): boolean => {
    const now = active.get(siteOf(item));
    if (!now) return active.size < concurrency;
    return now.overlap && now.calls < siteWidth && !oneAtATime.has(siteOf(item)) && mayOverlap(item);
  };
  const running = new Map<number, Promise<{ index: number; result: BatchResult }>>();
  const finished = new Map<number, BatchResult>();
  let next = 0;
  try {
    while (next < count) {
      for (;;) {
        // a site's calls start in input order: its first pending one is the only one that may start
        const seen = new Set<string>();
        const at = pending.findIndex((item) => {
          const site = siteOf(item);
          if (seen.has(site)) return false;
          seen.add(site);
          return startable(item);
        });
        if (at < 0) break;
        const item = pending.splice(at, 1)[0]!;
        const now = active.get(siteOf(item));
        if (now) now.calls++;
        else active.set(siteOf(item), { calls: 1, overlap: !oneAtATime.has(siteOf(item)) && mayOverlap(item) });
        running.set(
          item.index,
          run(item).then((result) => ({ index: item.index, result })),
        );
      }
      const { index, result } = await Promise.race(running.values());
      running.delete(index);
      const site = siteOf(result);
      if (result.class === "rate" || result.class === "blocked") oneAtATime.add(site);
      if (!--active.get(site)!.calls) active.delete(site);
      finished.set(index, result);
      while (finished.has(next)) {
        const ready = finished.get(next)!;
        finished.delete(next++);
        yield ready;
      }
    }
  } finally {
    await Promise.all(running.values());
  }
}
