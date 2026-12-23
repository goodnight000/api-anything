/**
 * `trace`: the attempts a call made, for a person or an agent asking why it was slow or failed. An entry is
 * made only when the call asks for one, holds no body and no header but the content type, and goes through
 * the redaction a `reason` does, with every address cut to its origin and path.
 */
import type { Class } from "./classify.js";
import type { Attempt } from "./heal.js";

/**
 * Why an attempt was made, when it is not the first at its tier: `retry` the same request again, `plain`
 * tier 1 without the browser's identity headers, `example` the op's own example args, to tell bad args
 * from a changed site, `recovery` after an auth answer or in place of a stale op's request, `heal` a
 * repaired or newer version of the op.
 */
export type TraceStep = "retry" | "plain" | "example" | "recovery" | "heal";

export interface TraceEntry {
  tier: 1 | 2 | 3;
  step?: TraceStep;
  class: Class;
  status?: number;
  /** the media type alone */
  contentType?: string;
  /** failures only */
  reason?: string;
  /** the attempt's time, the wait for its turn to send included */
  ms: number;
  /** tier 3: origin and path of the page the run ended on */
  page?: string;
}

const MAX_ENTRIES = 20;
const MAX_REASON = 600;

/** An http(s) address's origin and path; undefined for anything else. */
function originAndPath(url: string): string | undefined {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? `${u.origin}${u.pathname}` : undefined;
  } catch {
    return undefined;
  }
}

/** `text` with each address in it, a relative one with a query included, cut to its origin and path. */
const cutAddresses = (text: string) =>
  text
    // a JSON body's text may escape its slashes
    .replace(/\bhttps?:(?:\\?\/){2}[^\s"'<>]+/gi, (match) => {
      const url = match.replaceAll("\\/", "/");
      const end = /[).,;:\]]*$/.exec(url)![0];
      return `${originAndPath(url.slice(0, url.length - end.length)) ?? "[address]"}${end}`;
    })
    .replace(/(^|[\s"'(=:,;])(\\?\/[^\s"'<>?#]*)[?#][^\s"'<>)]*/g, "$1$2");

/** `a` as its trace shows it. `hide`: the redaction of the attempt's own `reason`. */
export function traceEntry(
  a: Attempt,
  step: TraceStep | undefined,
  ms: number,
  hide: (s: string) => string,
): TraceEntry {
  const page = a.page && originAndPath(a.page);
  const type = /^[\w.+-]+\/[\w.+-]+/.exec(a.contentType ?? "")?.[0].slice(0, 100);
  return {
    tier: a.tier,
    ...(step ? { step } : {}),
    class: a.class,
    ...(a.status !== undefined ? { status: a.status } : {}),
    ...(type ? { contentType: hide(type) } : {}),
    ...(a.class !== "ok" ? { reason: cutAddresses(hide(a.reason).slice(0, MAX_REASON)) } : {}),
    ms,
    ...(page ? { page: hide(page) } : {}),
  };
}

/**
 * A call's trace: the last 20 attempts. `hide`: the redaction of the call's own `reason`, which knows the
 * values later attempts brought. A second attempt of the ladder at one tier follows an auth answer's
 * recovery, or repeats a request the server failed.
 */
export function traceOf(log: Attempt[], hide: (s: string) => string): TraceEntry[] {
  const before = new Map<number, Class>();
  const out: TraceEntry[] = [];
  for (const { traced: t } of log) {
    if (!t) continue;
    const { tier, step, class: cls, ...rest } = t;
    const earlier = before.get(tier);
    const why = step ?? (earlier && (earlier === "auth" ? "recovery" : "retry"));
    if (!step) before.set(tier, cls);
    out.push({
      tier,
      ...(why ? { step: why } : {}),
      class: cls,
      ...rest,
      ...(rest.contentType ? { contentType: hide(rest.contentType) } : {}),
      ...(rest.reason ? { reason: hide(rest.reason) } : {}),
      ...(rest.page ? { page: hide(rest.page) } : {}),
    });
  }
  return out.slice(-MAX_ENTRIES);
}
