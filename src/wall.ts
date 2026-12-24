/**
 * What a call that met a wall (a bot challenge, a refusal of this network, a page the site wants
 * finished first) is told to do, from what that call may carry: `call`, the cool-down's answer and
 * `status` all ask here, so none of them suggests a step that cannot reach the call.
 */
import { attached, browseEnv, browseMode, browseName, userSessions, windowWhere } from "./attach.js";
import type { NextCall, Retry } from "./execute.js";
import { pageLogin } from "./login.js";
import type { Operation, Site } from "./spec.js";

/**
 * Whether this op goes without the user's cookies and session values: a request that is no GET or HEAD,
 * of a spec an agent pulled (page text may have steered it there), may change something whatever the
 * spec says it is. A human's pull and a bundled spec upgraded from the registry keep them: the registry
 * serves no such op to anyone but its uploader until a maintainer reviewed it (a POST read, a slot
 * holding a cookie or session ref), and the seeded POST reads need theirs (airbnb search).
 */
export function bareCall(site: Pick<Site, "shared">, op: Operation): boolean {
  // An unreviewed candidate is a public read by the registry's rules, so it needs no session; and a
  // GET can do harm with the user's cookies too (a one-click account action), whoever pulled it.
  if (site.shared && op.version?.status === "candidate") return true;
  if (site.shared?.by !== "agent") return false;
  const method = op.request.method.toUpperCase();
  return method !== "GET" && method !== "HEAD";
}

/**
 * What can clear a wall for a call of `op`. `window`: the sign-in window, whose kept cookies the call
 * sends. `own-browser`: api-anything's own browser only: a spec someone else wrote, while attached,
 * gets none of the stored cookies at tiers 2 and 3 there (browser.ts `seed`). `none`: a bare call,
 * which sends no cookie at any tier, so nothing a window keeps reaches it. `own-tab`: with
 * API_ANYTHING_CDP_SESSIONS=user the user's own spec runs in the attached browser's own context, so
 * the wall is cleared in a tab of the user's there, and no window is opened.
 */
export type Reach = "window" | "own-browser" | "own-tab" | "browse" | "guest" | "none";

const bridgeHandles = (shared: Site["shared"], op: Operation): boolean =>
  !shared && browseMode() && !op.publicOnly && op.readOnly;

const reachOf = (shared: Site["shared"], op?: Operation): Reach => {
  if (shared) return attached() ? "own-browser" : "window";
  if (op) {
    if (bridgeHandles(shared, op)) return "browse";
    return userSessions() ? "own-tab" : "window";
  }
  return browseMode() && !attached() ? "browse" : userSessions() ? "own-tab" : "window";
};

/**
 * `guest`: with API_ANYTHING_CDP_SESSIONS=user, an op an agent learned over MCP (`publicOnly`) keeps
 * api-anything's own context of the attached browser: the user's own tab clears nothing for it, and
 * the window, which would, is not opened in that mode. With a bridge and no attached browser, a
 * publicOnly op does not run either (the bridge only runs the user's own read ops).
 */
export function wallReach(shared: Site["shared"], op: Operation): Reach {
  if (bareCall({ shared }, op)) return "none";
  if (!shared && op.publicOnly && ((browseMode() && !attached()) || userSessions())) return "guest";
  return reachOf(shared, op);
}

/**
 * A wall, as the site showed it. `consent` and `page` (terms, verify it's you) at `at`, the address
 * shown as a spec's is; `refused`: a 403 with no challenge or sign-in to clear; `challenge`: a bot check.
 */
export interface Wall {
  kind: "consent" | "page" | "refused" | "challenge";
  at?: string;
}

/** The wall in words, as a `next` names it. */
export const wallSaid = (w: Wall) =>
  w.kind === "consent"
    ? `the site asks this visitor for a cookie-consent choice first${w.at ? ` (${w.at})` : ""}`
    : w.kind === "page"
      ? `the site wants a page finished first (consent, terms, or verify it's you)${w.at ? ` at ${w.at}` : ""}`
      : w.kind === "refused"
        ? "the site refuses requests from this machine or network"
        : "the site is challenging automated requests";

/** Why nothing a window does reaches a bare call of `op`, and what does work instead. */
function noReach(site: string, op: Operation, shared: Site["shared"]): string {
  const own = `learn the page as an operation of the user's own, under a site name of their own: api-anything add <name> ${op.name} <page url>${op.readOnly ? "" : " --write"}`;
  if (shared && op.version?.status === "candidate")
    return `${op.name} of ${site} is a version from the catalog that no maintainer has confirmed yet, and a call of one sends none of the stored cookies, so nothing a window keeps reaches it: do not retry as it is. What works: wait until the registry confirms the version, then pull the site again (api-anything pull ${site}), or ${own}`;
  return `an agent pulled ${site} from the catalog, and a ${op.request.method.toUpperCase()} of a spec an agent pulled sends none of the stored cookies, so nothing a window keeps reaches it: do not retry as it is. What works: ask the user to pull it themselves, in a terminal: api-anything pull ${site} (a spec the user pulled sends their cookies), or ${own}`;
}

/** The api-anything's-own-browser step, for a spec someone else wrote while attached. */
const ownBrowser = (site: string) =>
  `${site} is a spec pulled from the catalog, which carries none of the stored cookies in the attached browser (API_ANYTHING_CDP), so a window there would clear nothing for its calls. Ask the user to unset API_ANYTHING_CDP and run api-anything login ${site} --window, which opens api-anything's own browser, whose profile keeps what they do there; then retry once with API_ANYTHING_CDP unset`;

const OWN_TAB =
  "in a tab of their own in the browser api-anything is attached to (API_ANYTHING_CDP_SESSIONS=user: this call runs in that browser's own context, so no window is opened)";

/** The step for an op an agent learned over MCP while the user's own specs run in the browser's own context. */
const guestOnly = (site: string, op: Operation) =>
  browseMode() && !attached()
    ? `${op.name} was learned by an agent over MCP, so it sends none of the user's cookies and the ${browseName()} (${browseEnv()}) does not run it. Ask the user to unset ${browseEnv()} and run api-anything login ${site} --window, then retry once with it unset; or to learn the page themselves, which makes the op theirs: api-anything add ${site} ${op.name} ...`
    : `${op.name} was learned by an agent over MCP, so it runs in api-anything's own context of the attached browser, not in the user's (API_ANYTHING_CDP_SESSIONS=user), and what the user clears in a tab of their own does not reach it. Ask the user to unset API_ANYTHING_CDP_SESSIONS and run api-anything login ${site} --window, then retry once with it unset; or to learn the page themselves, which makes the op theirs: api-anything add ${site} ${op.name} ...`;

/** What ends the wait after a block there: `login --window` opens nothing in that mode, and still counts as the user having looked. */
const thenLogin = (site: string) =>
  `then run api-anything login ${site} --window, which opens no window in this mode and ends the wait after a block; then retry once`;

/** The step in the user's own browser, for each wall they can answer in a tab of theirs. */
function ownTabStep(site: string, w: Wall): string {
  if (w.kind === "consent")
    return `${wallSaid(w)}, which api-anything never makes for the user: ask the user to open ${site}'s page ${OWN_TAB} and make the choice there; ${thenLogin(site)}`;
  if (w.kind === "refused")
    return `${wallSaid(w)} (a 403 with no challenge or sign-in to clear): do not retry as it is; the page may show why: ask the user to open ${site}'s page ${OWN_TAB}; ${thenLogin(site)}`;
  return `${wallSaid(w)}: ask the user to open ${site}'s page ${OWN_TAB} and clear the challenge there; ${thenLogin(site)}`;
}

/** The step for a wall met through the extension bridge: the user clears it in the Chrome they are signed into. */
function browseStep(site: string, w: Wall): string {
  const where = `in the Chrome they are signed into (${browseEnv()} runs tier-2 fetches there)`;
  if (w.kind === "consent")
    return `${wallSaid(w)}, which api-anything never makes for the user: ask the user to open ${site}'s page ${where} and make the choice there; ${thenLogin(site)}`;
  if (w.kind === "refused")
    return `${wallSaid(w)} (a 403 with no challenge or sign-in to clear): do not retry as it is; the page may show why: ask the user to open ${site}'s page ${where}; ${thenLogin(site)}`;
  return `${wallSaid(w)}: ask the user to open ${site}'s page ${where} and clear the challenge there; ${thenLogin(site)}`;
}

/**
 * The window's step for the user's own spec, for each wall a window answers. `page`: the op's own
 * page when it differs from the site's base (execute.ts `wallPage`): the wall is on it, so that is
 * the page whose sign-in or challenge is to be cleared.
 */
function windowStep(site: string, w: Wall, page?: string): string {
  const where = windowWhere();
  const login = page ? `api-anything login ${pageLogin(site, page).cli}` : `api-anything login ${site}`;
  if (w.kind === "consent")
    return `${wallSaid(w)}, which api-anything never makes for the user: ask the user to run ${login} --window${where}, make the choice on the site's page there and close the window (the cookies the site sets then are kept for ${site}); then retry once`;
  if (w.kind === "refused")
    return `${wallSaid(w)} (a 403 with no challenge or sign-in to clear): do not retry as it is; a window may show why: ask the user to run ${login} --window${where}, then retry once`;
  return `${wallSaid(w)}: ask the user to run ${login} --window${where} and clear the challenge in the window, then retry once`;
}

/**
 * What a call of `op` that met `w` is told. `page`: the op's own page with the call's args, when a
 * window may open it (`execute.ts` `wallPage`); the site's baseUrl otherwise. A `page` wall is the
 * everyday browser's to finish (execute.ts `unfinishedNext`) unless nothing reaches the call:
 * undefined then.
 */
export function wallStep(
  site: string,
  op: Operation,
  shared: Site["shared"],
  w: Wall,
  page?: string,
): { next: string; nextCall: NextCall; retry: Retry } | undefined {
  const reach = wallReach(shared, op);
  if (reach === "none")
    return { next: `${wallSaid(w)}. ${noReach(site, op, shared)}`, nextCall: { action: "report" }, retry: "no" };
  if (w.kind === "page") return undefined;
  if (reach === "own-browser")
    return { next: `${wallSaid(w)}: ${ownBrowser(site)}`, nextCall: { action: "report" }, retry: "after_fix" };
  if (reach === "guest")
    return { next: `${wallSaid(w)}: ${guestOnly(site, op)}`, nextCall: { action: "report" }, retry: "after_fix" };
  return {
    next:
      reach === "own-tab" ? ownTabStep(site, w) : reach === "browse" ? browseStep(site, w) : windowStep(site, w, page),
    nextCall: { action: "login", mode: "window", ...(page ? { url: page } : {}) },
    retry: "after_fix",
  };
}

/**
 * What a call is told while its site cools down after a block at every tier: nothing is sent. `op`:
 * the call's, when there is one (`status` names a site's cool-down, which the op that met it recorded).
 */
export function coolStep(
  site: string,
  op: Operation | undefined,
  shared: Site["shared"],
): { next: string; nextCall?: NextCall; retry?: Retry } {
  const wait = "the site blocked its last call at every tier: do not retry before retryAfterMs";
  const reach = op ? wallReach(shared, op) : reachOf(shared);
  if (reach === "none" && op)
    return { next: `${wait}. ${noReach(site, op, shared)}`, nextCall: { action: "report" }, retry: "no" };
  if (reach === "own-browser")
    return {
      next: `${wait}. ${ownBrowser(site)} (a login ends the wait)`,
      nextCall: { action: "report" },
      retry: "after_fix",
    };
  if (reach === "guest" && op)
    return { next: `${wait}. ${guestOnly(site, op)}`, nextCall: { action: "report" }, retry: "after_fix" };
  if (reach === "own-tab")
    return {
      next: `${wait}. To look sooner, ask the user to open ${site}'s page ${OWN_TAB} and clear what it shows there; ${thenLogin(site)}`,
    };
  if (reach === "browse")
    return {
      next: `${wait}. To look sooner, ask the user to open ${site}'s page in the Chrome they are signed into and clear what it shows there; ${thenLogin(site)}`,
    };
  return {
    next: `${wait}. To look sooner, ask the user to run api-anything login ${site} --window${windowWhere()} (a login ends the wait), then retry once`,
  };
}
