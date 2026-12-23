/**
 * `sessions`: each stored sign-in, where it came from and when it ends, and the problems `status` says
 * about it. Read from the local files only: nothing is sent, and no value of a cookie, a session value or
 * an address is in any answer, only cookie names.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { askWindow, userSessions } from "./attach.js";
import { profileLabel } from "./import.js";
import { cookieNames, resolveLoginTarget } from "./login.js";
import { SealError } from "./seal.js";
import { expired, home, loadSession, loggedIn, safeName, sessionFile, signInCookies } from "./session.js";
import type { Site } from "./spec.js";
import { loadSite } from "./store.js";
import type { StoredCookie } from "./types.js";

/** a sign-in that ends within this is said to be expiring */
const SOON_MS = 3 * 24 * 60 * 60_000;

export type SessionProblem = "session_expired" | "session_expiring";

export interface SessionEntry {
  site: string;
  loggedIn?: boolean;
  /** as `login` prints it: "chrome:Profile 1", "window" or "file"; absent when no login is on record */
  source?: string;
  /** the browser profile, as `login --profile` takes it */
  profile?: string;
  /** names only */
  signInCookies?: string[];
  /** the names the spec pins as its login (`loginCookies`) that the session holds no live cookie of */
  missing?: string[];
  /** when the earliest of them expires; absent when none of them says */
  expiresAt?: string;
  updatedAt?: string;
  problem?: SessionProblem;
  /** why the session file could not be opened */
  error?: string;
  next?: string;
}

const specOf = (site: string): Site | undefined => {
  try {
    return loadSite(site)?.site;
  } catch {
    return undefined; // the commands that use a corrupt spec report it
  }
};

const needsSignIn = (spec: Site | undefined) => !!spec?.operations.some((o) => o.learnedLoggedIn);

/** The earliest end these cookies give, in ms; a cookie with no date, or none a clock can hold, gives none. */
function earliest(cookies: StoredCookie[]): number | undefined {
  const ends = cookies.map((c) => c.expires * 1000).filter((ms) => ms > 0 && ms <= 8.64e15);
  return ends.length ? Math.min(...ends) : undefined;
}

/** How the user signs in again, by where the session came from. */
function signInAgain(site: string, source: string | undefined, shared: boolean): string {
  if (userSessions() && !shared)
    return "ask the user to sign in to the site again in the browser api-anything is attached to, in a tab of their own (API_ANYTHING_CDP_SESSIONS=user)";
  if (source === "window") return `${askWindow(site)} and sign in there`;
  if (source === "file")
    return "ask the user to export the site's cookies again from a browser signed in to it, and to import that file with login's --cookies";
  return source
    ? `ask the user to sign in to the site in ${profileLabel(source).label} if it is signed out there, then run: api-anything login ${site}`
    : `ask the user to run: api-anything login ${site}`;
}

function entryOf(site: string, now: number): SessionEntry {
  const spec = specOf(site);
  try {
    const s = loadSession(site);
    const pins = spec?.loginCookies;
    const live = signInCookies(s.cookies, pins, s.guestCookies, now);
    const signedIn = loggedIn(s.cookies, pins, s.guestCookies, now);
    // at time 0 no cookie has expired yet: the ones that have since are found too
    const held = signInCookies(s.cookies, pins, s.guestCookies, 0);
    const ended = held.filter((c) => expired(c, now));
    const ends = earliest(signedIn ? live : ended);
    // A save drops a cookie that expired, so a login on record can be left with none to date it by. Said only
    // where the site is known to need one, and, as before a write, with guest names counted as a sign-in.
    const gone = !!s.source && (!!pins?.length || needsSignIn(spec)) && !loggedIn(s.cookies, pins, undefined, now);
    const problem: SessionProblem | undefined = signedIn
      ? ends !== undefined && ends - now <= SOON_MS
        ? "session_expiring"
        : undefined
      : ended.length || gone
        ? "session_expired"
        : undefined;
    const missing = pins?.filter((name) => !live.some((c) => c.name === name)) ?? [];
    const again = problem && signInAgain(site, s.source, !!spec?.shared);
    return {
      site,
      loggedIn: signedIn,
      ...(s.source ? { source: s.source } : {}),
      ...(s.source && s.source !== "window" && s.source !== "file" ? { profile: profileLabel(s.source).profile } : {}),
      signInCookies: cookieNames(signedIn ? live : held),
      ...(missing.length ? { missing } : {}),
      ...(ends !== undefined ? { expiresAt: new Date(ends).toISOString() } : {}),
      ...(s.updatedAt ? { updatedAt: s.updatedAt } : {}),
      ...(problem ? { problem } : {}),
      ...(again ? { next: problem === "session_expiring" ? `to renew it before it ends, ${again}` : again } : {}),
    };
  } catch (e) {
    return {
      site,
      error: (e as Error).message.split("\n")[0]!,
      next:
        e instanceof SealError
          ? e.next
          : `delete ${sessionFile(site)}, then ask the user to run api-anything login ${site} if the site needs an account`,
    };
  }
}

/** The sites with a stored session here. */
function stored(): string[] {
  let files: string[];
  try {
    files = readdirSync(join(home(), "sessions"));
  } catch {
    return []; // no session yet
  }
  return files
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -5))
    .filter((name) => {
      try {
        return safeName(name) === name;
      } catch {
        return false; // no session of ours has such a name
      }
    })
    .sort();
}

/** Every stored session, or the one `target` names, as `login` would name it; none when it has no session. */
export function sessions(target?: string, now = Date.now()): SessionEntry[] {
  if (target === undefined) return stored().map((site) => entryOf(site, now));
  const names = [() => safeName(target), () => resolveLoginTarget(target).site];
  for (const name of names) {
    try {
      const site = name();
      if (existsSync(sessionFile(site))) return [entryOf(site, now)];
    } catch {
      // not a site name, or no site, domain or address
    }
  }
  return [];
}

/** What `status` says of the sessions of sites whose operations need a sign-in: expired, or about to be. */
export function sessionProblems(
  site?: string,
  now = Date.now(),
): { site: string; problem: SessionProblem; detail: string; next: string }[] {
  return stored()
    .filter((name) => (site === undefined || name === site) && needsSignIn(specOf(name)))
    .flatMap((name) => {
      const { problem, expiresAt, signInCookies: names = [], missing, next } = entryOf(name, now);
      if (!problem || !next) return [];
      const which = names.length ? ` (${names.join(", ")})` : "";
      const detail =
        problem === "session_expiring"
          ? `the stored sign-in${which} ends at ${expiresAt}`
          : expiresAt
            ? `the stored sign-in${which} expired at ${expiresAt}`
            : `the stored session holds no live ${missing ? `${missing.join(", ")} cookie` : "sign-in cookie"}: it expired, or the site ended it`;
      return [{ site: name, problem, detail, next }];
    });
}
