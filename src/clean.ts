/**
 * A call with no cookies and no session values, over plain HTTP only: whether an operation is public.
 * learnsite.ts's clean replay asks it before an op is shared automatically, and background verification
 * asks it of someone else's candidate, so neither ever sends the user's sessions.
 */
import { BudgetSpent, type SendBudget } from "./budget.js";
import { type Class, judge, type Observed } from "./classify.js";
import { DEADLINE, DeadlineExceeded, within } from "./deadline.js";
import { withDefaults } from "./http.js";
import { LookupFailed, sendDerived } from "./lookup.js";
import type { Session } from "./session.js";
import type { Operation } from "./spec.js";

export interface CleanResult {
  class: Class;
  reason: string;
  data?: unknown;
  status?: number;
  retryAfterMs?: number;
  operationRateLimit?: true;
  rateLimitResetAt?: number;
  /** the site's budget refused the send: nothing went */
  budget?: true;
  /** with `error`: the answer was the site's cookie-consent step (classify.ts), which says nothing of the op */
  wall?: "consent";
  ms: number;
}

/** `judge`, held to `DEADLINE.read`: past it the same answer takes as long again, so it is an error, never a drift. */
export function judgeInTime(op: Operation, r: Observed): ReturnType<typeof judge> {
  try {
    return within(() => judge(op, r), DEADLINE.read);
  } catch (e) {
    if (!(e instanceof DeadlineExceeded)) throw e;
    return { class: "error", reason: `the answer was not read: ${e.message}` };
  }
}

export async function cleanCall(
  op: Operation,
  args: Record<string, unknown>,
  o: {
    site: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    minIntervalMs?: number;
    /** someone else's op (background verification): only https to public addresses, every redirect hop too (`SendOptions.publicOnly`) */
    publicOnly?: boolean;
    /** the site's budget, checked and counted at the send */
    budget?: SendBudget;
  },
): Promise<CleanResult> {
  const t0 = performance.now();
  if (!op.readOnly) return { class: "input", reason: "a write is never replayed", ms: 0 };
  const empty: Session = { cookies: [], values: {} };
  try {
    const r = await sendDerived(op, withDefaults(op, args), empty, {
      site: o.site,
      fetchImpl: o.fetchImpl,
      timeoutMs: o.timeoutMs ?? 20_000,
      minIntervalMs: o.minIntervalMs,
      publicOnly: o.publicOnly,
      budget: o.budget,
    });
    const j = judgeInTime(op, r);
    return {
      class: j.class,
      reason: j.reason,
      ...(j.data !== undefined ? { data: j.data } : {}),
      status: r.status,
      ...(j.retryAfterMs !== undefined ? { retryAfterMs: j.retryAfterMs } : {}),
      ...(j.operationRateLimit ? { operationRateLimit: true } : {}),
      ...(j.rateLimitResetAt !== undefined ? { rateLimitResetAt: j.rateLimitResetAt } : {}),
      ...(j.wall ? { wall: j.wall } : {}),
      ms: r.ms,
    };
  } catch (e) {
    if (e instanceof BudgetSpent)
      return {
        class: "rate",
        reason: e.message,
        retryAfterMs: e.retryAfterMs,
        budget: true,
        ms: Math.round(performance.now() - t0),
      };
    if (e instanceof LookupFailed)
      return {
        class: e.judged.class,
        reason: e.judged.reason,
        status: e.judged.status,
        ms: Math.round(performance.now() - t0),
      };
    return { class: "error", reason: (e as Error).message.split("\n")[0]!, ms: Math.round(performance.now() - t0) };
  }
}
