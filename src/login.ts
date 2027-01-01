/**
 * login = get a signed-in session for a site. By default it IMPORTS cookies from the user's
 * everyday browser (they are almost always already signed in there); `--window` and `--cookies`
 * are the other two sources. This module wires the pure import (import.ts) to the session store
 * and the persistent browser profile, and re-imports on a self-healing auth failure. The first import
 * of a site from a browser profile waits for a person's yes (`ImportRefused` without one).
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { AttachError, attachEndpoint, attached, browseMode, userSessions } from "./attach.js";
import {
  addCookiesToProfile,
  browserAvailable,
  clearProfileSite,
  forgetAttachedSite,
  login,
  type WindowDialog,
} from "./browser.js";
import { dropCaptures, profileDir } from "./heal.js";
import { publicAddress } from "./http.js";
import {
  belongs,
  chooseProfile,
  cookiesFromFile,
  type ImportedSession,
  type ImportPin,
  parsePin,
  profileLabel,
} from "./import.js";
import { profileSignedIn } from "./profile-state.js";
import { siteFetch } from "./proxy.js";
import {
  type ImportApproval,
  loadSession,
  loggedIn,
  mayCarryAccount,
  mergeCapture,
  parseSetCookie,
  recordLogout,
  renewedSignIn,
  type Session,
  safeName,
  saveSession,
  sessionFile,
  signInCookies,
  siteOf,
  UNASKED_COOKIE,
  withLock,
} from "./session.js";
import { cookiesPrint } from "./snapshots.js";
import { alreadyPushed, clearCoolDown, clearRecoveryHold, listSites, loadSite, recordPushed, specOf } from "./store.js";
import type { StoredCookie } from "./types.js";

/** The known site whose baseUrl is on this host (www. or not). */
function siteOnHost(host: string): string | undefined {
  const bare = (h: string) => h.toLowerCase().replace(/^www\./, "");
  return listSites().find((n) => {
    try {
      return bare(new URL(loadSite(n)!.site.baseUrl).hostname) === bare(host);
    } catch {
      return false; // a corrupt spec is reported by the commands that use it
    }
  });
}

/**
 * Turn a login target into { site, url, loginCookies }: a site name ("linkedin"), a domain
 * ("linkedin.com", "www.linkedin.com") or a URL. A domain or URL on a known site's host is that
 * site; any other one is a new site named after its host.
 */
export function resolveLoginTarget(
  target: string,
  /**
   * the name to keep a page's session under when no site has it yet: a learning the window clears the
   * way for then reads it there (`loginHint`). A name whose spec or stored session is on another
   * registrable domain is refused, before any window opens.
   */
  as?: string,
): { site: string; url: string; loginCookies?: string[] } {
  if (as !== undefined && /^https?:\/\//i.test(target)) {
    const name = safeName(as);
    const known = loadSite(name)?.site;
    if (known && siteOf(new URL(known.baseUrl).hostname.toLowerCase()) !== hostOf(target))
      throw new Error(`site "${name}" is ${known.baseUrl}, not on ${hostOf(target)}: a name holds one site`);
    // a session with no spec is bound to its domains too: another one's sign-in would replace its jar
    const held = known ? [] : sessionDomains(name);
    if (held.length && !held.includes(hostOf(target)))
      throw new Error(
        `"${name}" holds a session for ${held.join(", ")}, not ${hostOf(target)}: a name holds one site. Give the page a name of its own, or log the old one out first: api-anything logout ${name}`,
      );
    return known ? { site: name, url: target, loginCookies: known.loginCookies } : { site: name, url: target };
  }
  let url = target;
  if (!/^https?:\/\//i.test(target)) {
    const known = /^[a-z0-9][a-z0-9._-]*$/i.test(target) ? loadSite(target) : undefined;
    if (known) return { site: known.site.name, url: known.site.baseUrl, loginCookies: known.site.loginCookies };
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/.*)?$/i.test(target))
      throw new Error(`no site "${target}": give a site name from api-anything sites, a domain (example.com) or a URL`);
    url = `https://${target}`;
  }
  const host = new URL(url).hostname.toLowerCase();
  const name = siteOnHost(host);
  if (name) {
    const s = loadSite(name)!.site;
    // a bare domain means the site itself; a full URL may name its sign-in page
    return { site: s.name, url: url === target ? url : s.baseUrl, loginCookies: s.loginCookies };
  }
  return { site: host.replace(/^www\./, ""), url };
}

/**
 * The registrable domains a stored session of `site` is on: its cookies' and the imports a person
 * approved. None when there is no session, or it cannot be read (its own commands report that).
 */
function sessionDomains(site: string): string[] {
  if (!existsSync(sessionFile(site))) return [];
  try {
    const s = loadSession(site);
    const domains = [
      ...s.cookies.map((c) => siteOf(c.domain.replace(/^\./, "").toLowerCase())),
      ...(s.imports ?? []).map((a) => a.domain),
    ];
    return [...new Set(domains)].sort();
  } catch {
    return [];
  }
}

/** A shell word as typed: quoted when it holds anything a shell reads (a URL's ? or &). */
const shellWord = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);

/**
 * How a hint names the login of `site` for the page at `url`, so it can be followed as written: by the
 * site's name once that resolves, else by the page with the name the learning that follows uses
 * (`--site`; MCP: `url` beside `site`), so what the window keeps is stored where that learning reads it.
 */
export function loginHint(site: string, url: string): { cli: string; call: { site: string; url?: string } } {
  let known = false;
  try {
    // a spec of that name: a name with no spec that looks like a domain would open that domain's home, not the page
    known = !!loadSite(site) && resolveLoginTarget(site).site === site;
  } catch {
    // no site of that name yet
  }
  return known ? { cli: site, call: { site } } : pageLogin(site, url);
}

/** The login of the page at `url` itself, its session kept under `site`: whatever the site's baseUrl shows. */
export const pageLogin = (site: string, url: string) => ({
  cli: `${shellWord(url)} --site ${site}`,
  call: { site, url },
});

/**
 * What `login` takes to open `url` for `site` once more: the site's name when that alone opens it, else the
 * page, with `--site` when its address does not name the site.
 */
export function sameLogin(site: string, url: string): string {
  const opens = (target: string) => {
    try {
      const t = resolveLoginTarget(target);
      return t.site === site && t.url === url;
    } catch {
      return false; // no site of that name yet
    }
  };
  return opens(site) ? site : opens(url) ? shellWord(url) : pageLogin(site, url).cli;
}

/**
 * The hosts the user pre-approved for a browser import with no one at a terminal, for automation they
 * set up themselves: `API_ANYTHING_ALLOW_IMPORT=github.com,linkedin.com`. A host counts for its whole site.
 */
export function importAllowed(url: string): boolean {
  const site = hostOf(url);
  return (process.env.API_ANYTHING_ALLOW_IMPORT ?? "")
    .split(",")
    .map((h) =>
      h
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, "")
        .replace(/[/:].*$/, ""),
    )
    .some((h) => !!h && siteOf(h) === site);
}

/**
 * A browser import refused before any cookie value was read: a first import of the site (or one from
 * another profile than the one chosen before) with no one to ask, or the person said no.
 */
export class ImportRefused extends Error {
  constructor(
    /** the registrable domain whose cookies would have been read: what `API_ANYTHING_ALLOW_IMPORT` takes */
    readonly domain: string,
    readonly declined: boolean,
    readonly from?: string,
  ) {
    super(
      declined
        ? `not imported: you said no to importing ${domain} cookies from ${from}`
        : `importing ${domain} cookies from ${from ?? "your everyday browser"} needs a yes from a person at a terminal, the first time`,
    );
    this.name = "ImportRefused";
  }
}

/** Asks a person a yes/no question whose default is no. */
export type ConfirmImport = (question: string) => Promise<boolean>;

const sameProfile = (a: string, b: string) => {
  const x = parsePin(a);
  const y = parsePin(b);
  return x.browser?.toLowerCase() === y.browser?.toLowerCase() && x.profile === y.profile;
};

export interface ImportOptions {
  loginCookies?: string[];
  /** "Chrome/Profile 1" or a session source "chrome:Profile 1" */
  profile?: string;
  /**
   * Asks the person at the terminal before a browser profile's cookies are read for the first time for
   * this site. Without it, only a re-import from the profile chosen before, or a host in
   * `API_ANYTHING_ALLOW_IMPORT`, reads anything; anything else throws `ImportRefused`.
   */
  confirm?: ConfirmImport;
  /** a cookies.txt / JSON export, for servers/CI with no browser */
  file?: string;
  /** also inject into api-anything's browser profile (default true when a browser is present) */
  pushProfile?: boolean;
  /** guest names to judge the import by and save with it (`knownGuests`); default the session's */
  guest?: string[];
  /** @internal `reimportIfBrowser`'s: no person signed in, so cookies Chrome got minutes ago are not put there again */
  renewal?: boolean;
}

const PROBE_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

/**
 * The names of the cookies a signed-out visitor of `url` is given: a GET with no cookies, following
 * up to five redirects within the site, reading every Set-Cookie. A cookie page script sets is not
 * seen, but the session cookie a framework gives every visitor (laravel_session, a Rails
 * _app_session, ci_session) is the server's, and a browser would cost a launch and a profile of its
 * own. Undefined when the site did not answer. `refuse`: why an address may not be asked (MCP's
 * login passes `publicAddress`); the probe stops at the first one it refuses, a redirect's included.
 */
export async function guestCookieNames(
  url: string,
  fetchImpl: typeof fetch = siteFetch,
  refuse?: (url: string) => Promise<string | undefined>,
): Promise<string[] | undefined> {
  const given = await guestCookieValues(url, fetchImpl, refuse);
  return given && [...given.keys()].sort();
}

/** `guestCookieNames`, with the value each was given (the last one, when two hops set it). */
export async function guestCookieValues(
  url: string,
  fetchImpl: typeof fetch = siteFetch,
  refuse?: (url: string) => Promise<string | undefined>,
): Promise<Map<string, string> | undefined> {
  const site = hostOf(url);
  const names = new Map<string, string>();
  let at = url;
  try {
    for (let hop = 0; hop <= 5; hop++) {
      if (refuse && (await refuse(at))) break;
      const res = await fetchImpl(at, {
        redirect: "manual",
        headers: { "user-agent": PROBE_UA, accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
        signal: AbortSignal.timeout(5000),
      });
      for (const line of res.headers.getSetCookie()) {
        const c = parseSetCookie(line, at);
        if (c && (c.expires < 0 || c.expires * 1000 > Date.now())) names.set(c.name, c.value); // not a deletion
      }
      await res.body?.cancel();
      const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!location) break;
      const next = new URL(location, at);
      if (!/^https?:$/.test(next.protocol) || siteOf(next.hostname.toLowerCase()) !== site) break;
      at = next.href;
    }
  } catch {
    if (!names.size) return undefined; // no answer: nothing learned
  }
  return names;
}

/** Two lists of guest names as one: a name a signed-out visit was once given proves nothing, ever. */
const union = (a: string[] = [], b: string[] = []) => [...new Set([...a, ...b])].sort();

/**
 * The guest names to judge a login by: the session's, plus what a signed-out visit of `url` is given
 * now. Saved only with the login that uses them, so a failed login leaves the session as it was. A
 * site with pinned `loginCookies` is not probed: they decide alone.
 */
export async function knownGuests(
  site: string,
  url: string,
  loginCookies?: string[],
  fetchImpl?: typeof fetch,
  refuse?: (url: string) => Promise<string | undefined>,
  /** filled with what the signed-out visit was given, name to value */
  given?: Map<string, string>,
): Promise<string[]> {
  const stored = loadSession(site).guestCookies;
  if (loginCookies?.length) return stored ?? [];
  const now = await guestCookieValues(url, fetchImpl, refuse);
  for (const [k, v] of now ?? []) given?.set(k, v);
  return union(stored, now && [...now.keys()]);
}

export interface Imported extends ImportedSession {
  /** the cookies show a sign-in, by `loginCookies` or a login-looking name no signed-out visitor gets */
  signedIn: boolean;
  /**
   * The import brought sign-in cookies the jar did not hold, or held with other values. For a site
   * where neither side holds one any rule can name, any cookie that changed: one retry is worth it.
   */
  renewed: boolean;
  /** a `renewal` brought exactly the cookies an import put into Chrome minutes ago */
  unchanged?: true;
}

/**
 * Import a session for `site` and save it. Returns the source (e.g. "chrome:Profile 1", "file"),
 * or undefined when nothing was importable (the caller falls back to the visible window).
 */
export async function importSession(site: string, url: string, o: ImportOptions = {}): Promise<Imported | undefined> {
  let imported: ImportedSession | undefined;
  const guest = o.guest ?? loadSession(site).guestCookies;
  if (o.file) {
    const cookies = cookiesFromFile(readFileSync(o.file, "utf8"), url, o.file).filter((c) => forSite(c, url));
    imported = { cookies, source: "file", browser: "file", profile: o.file };
  } else {
    // An agent with a shell can run login itself, and macOS may hand over the Keychain key silently
    // ("Always Allow"): a (domain, profile) pair no person approved is read only on a person's yes.
    // Bound to the domain read, not the site key: a site's op on another domain, or a URL passed
    // under a known site's name, is a new choice.
    const domain = hostOf(url);
    const approved = importApprovals(site).filter((a) => a.domain === domain);
    const allowed = importAllowed(url);
    if (!approved.length && !allowed && !o.confirm) throw new ImportRefused(domain, false);
    const pin = o.profile ? parsePin(o.profile) : undefined;
    const chosen = chooseProfile({ url, loginCookies: o.loginCookies, pin, guest });
    if (chosen && !allowed && !approved.some((a) => sameProfile(a.source, chosen.source))) {
      const from = profileLabel(chosen.source).label;
      if (!o.confirm) throw new ImportRefused(domain, false, from);
      if (!(await o.confirm(`Import ${domain} cookies from ${from}?`))) throw new ImportRefused(domain, true, from);
    }
    if (chosen) {
      const { read, ...session } = chosen;
      imported = { ...session, cookies: read() };
    }
  }
  if (!imported?.cookies.length) return undefined;
  const { cookies } = imported;
  const before = withLock(sessionFile(site), () => {
    const s = loadSession(site);
    const guestCookies = o.guest ? union(s.guestCookies, o.guest) : s.guestCookies;
    // the migrated approval is written out before `source` changes, since it is derived from it
    const imports = importApprovals(site, s);
    if (imported.source !== "file" && !imports.some((a) => a.domain === hostOf(url) && a.source === imported.source))
      imports.push({ domain: hostOf(url), source: imported.source });
    saveSession(site, {
      ...s,
      cookies,
      source: imported.source,
      ...(guestCookies ? { guestCookies } : {}),
      ...(imports.length ? { imports } : {}),
    });
    return s.cookies;
  });
  clearCoolDown(site);
  const print = cookiesPrint(cookies);
  const unchanged = !!o.renewal && alreadyPushed(site, print);
  if (!o.renewal) clearRecoveryHold(site);
  const had = new Set(before.map((c) => `${c.name}=${c.value}`));
  const unnamed =
    !o.loginCookies?.length && !signInCookies(cookies, [], guest).length && !signInCookies(before, [], guest).length;
  if (!unchanged && o.pushProfile !== false && browserAvailable()) {
    try {
      await addCookiesToProfile(cookies, profileDir());
      recordPushed(site, print);
    } catch {
      // an open browser, a locked profile: the jar still works for tier 1
    }
  }
  return {
    ...imported,
    signedIn: loggedIn(cookies, o.loginCookies, guest),
    renewed:
      renewedSignIn(before, cookies, o.loginCookies, guest).length > 0 ||
      (unnamed && cookies.some((c) => !had.has(`${c.name}=${c.value}`))),
    ...(unchanged ? { unchanged } : {}),
  };
}

/** Where a session's cookies came from, as a human knows it. */
const sourceLabel = (source: string, file?: string) =>
  source === "file" ? `the cookies file${file ? ` ${file}` : ""}` : profileLabel(source).label;

/** The site's host as a human types it: "linkedin.com". */
const hostOf = (url: string) => siteOf(new URL(url).hostname.toLowerCase());

/**
 * What a login by import should say beyond `ok`: that the cookies show no sign-in, or that they are
 * the ones the session already held, so a call that said `auth` will say it again. Undefined when
 * the import brought a fresh sign-in.
 */
export function importWarning(url: string, r: Imported): string | undefined {
  const from = sourceLabel(r.source, r.profile);
  const signIn =
    r.source === "file"
      ? `export the cookies again from a browser signed in to ${hostOf(url)}, then run login again`
      : `sign in to ${hostOf(url)} in ${from}, then run login again`;
  if (!r.signedIn)
    return `none of the cookies imported from ${from} shows a sign-in: it looks signed out of ${hostOf(url)}. If calls say auth, ${signIn}`;
  if (!r.renewed)
    return `the login cookies imported from ${from} are the ones the session already held: nothing was renewed. If calls said auth, the site has ended that sign-in there too: ${signIn}`;
  return undefined;
}

const forSite = (c: StoredCookie, url: string) => belongs(c.domain, hostOf(url));

const isBrowserSource = (source?: string): source is string => !!source && source !== "window" && source !== "file";

/** The browser profile a human chose for this site ("chrome:Profile 1"), if its session came from one. */
export function browserSource(site: string): string | undefined {
  const source = loadSession(site).source;
  return isBrowserSource(source) ? source : undefined;
}

/**
 * A browser login saved under the host of the site's baseUrl while the site's own session has none: a
 * login run with the host before the site was added made a site of that name, and the site's calls
 * never renew from it. Undefined when the site's session has a browser source, or no such login exists.
 */
export function strayLogin(site: string): { site: string; source: string; fix: string } | undefined {
  try {
    if (browserSource(site)) return undefined;
    const baseUrl = loadSite(site)?.site.baseUrl;
    if (!baseUrl) return undefined;
    const host = new URL(baseUrl).hostname.toLowerCase().replace(/^www\./, "");
    if (host === safeName(site) || !existsSync(sessionFile(host))) return undefined;
    const source = browserSource(host);
    if (!source) return undefined;
    const { label, profile } = profileLabel(source);
    return {
      site: host,
      source,
      fix: `the sign-in imported from ${label} is saved under ${host}, not ${site}, so ${site}'s calls cannot renew it: ask the user to run in a terminal: api-anything login ${site} --profile "${profile}"`,
    };
  } catch {
    // an unreadable session or spec says nothing here
    return undefined;
  }
}

/** The registrable domain of a site's baseUrl, or of a site named after its host ("github.com"). */
function siteDomain(site: string): string | undefined {
  try {
    const baseUrl = loadSite(site)?.site.baseUrl;
    if (baseUrl) return hostOf(baseUrl);
  } catch {
    // a corrupt spec approves nothing
  }
  return site.includes(".") ? siteOf(site) : undefined;
}

/**
 * The (domain, profile) pairs a person approved importing for this site. A session saved before
 * approvals were recorded, whose source is a browser profile, counts as approved for that profile and
 * the registrable domain of the site's baseUrl only: the one domain that login could have read.
 */
export function importApprovals(site: string, s: Session = loadSession(site)): ImportApproval[] {
  if (s.imports) return s.imports.map((a) => ({ ...a }));
  const domain = isBrowserSource(s.source) ? siteDomain(site) : undefined;
  return domain && s.source ? [{ domain, source: s.source }] : [];
}

/**
 * Self-heal an imported session: re-import from the same browser profile once. Used when a call
 * classified `auth` and the session came from a browser (source "<browser>:<profile>"). No-op for
 * "window" (independent session) and "file" (no path to re-read) sources. `renewed` only when the
 * login cookies came back new: the same dead cookies again would only repeat the failure. `signIn`,
 * for a browser source: what the user does when the session still fails, as "sign in to
 * linkedin.com in Chrome profile "Work"", since `api-anything login` would import from there again;
 * `profile`, that profile as `--profile` takes it. `unchanged`: no other cookies came from it than
 * the ones an import brought minutes ago.
 */
export async function reimportIfBrowser(
  site: string,
  url: string,
  loginCookies?: string[],
): Promise<{ renewed: boolean; unchanged?: true; signIn?: string; profile?: string }> {
  let source: string | undefined;
  let imported: Imported | undefined;
  try {
    source = browserSource(site);
    if (!source) return { renewed: false };
    const pin: ImportPin = parsePin(source);
    imported = await importSession(site, url, {
      loginCookies,
      profile: `${pin.browser}/${pin.profile}`,
      renewal: true,
    });
  } catch (e) {
    // a domain no person approved for this profile: `api-anything login` in a terminal, which asks
    if (e instanceof ImportRefused || !source) return { renewed: false };
    // an unreadable session file, a profile with no cookies left, a full disk: no recovery
  }
  const { label, profile } = profileLabel(source);
  return {
    renewed: !!imported?.renewed,
    ...(!imported || imported.unchanged ? { unchanged: true } : {}),
    signIn: `sign in to ${hostOf(url)} in ${label}`,
    profile,
  };
}

/**
 * `kept`: no sign-in, but the names of the cookies the visitor's choices set, added to the jar
 * (`visitorChoices`); `account`: those of them that may carry an account (`mayCarryAccount`);
 * `declined`: the dialogs the window declined, by kind (`dialogKind`); `acceptWith`: with a confirm() of the
 * site's own among them, the command whose window accepts it
 */
export type WindowLogin = { cookies: StoredCookie[]; declined?: string[]; acceptWith?: string } & (
  | { ok: true; renewed: string[]; kept?: string[]; account?: string[] }
  | { ok: false; reason: string }
);

/**
 * The cookies a window set that are the visitor's own answer to the page (a cookie-consent choice, a
 * cleared challenge): a value at closing other than the one it had once the page had loaded
 * (`loaded`), whether or not a signed-out visitor is given a cookie of that name (a consent cookie
 * every visitor gets "pending", whose value the choice changes). Not an answer: a cookie the page load
 * set that nothing changed since; one the site rotates on every load (`rotating`); an analytics,
 * advertising or CSRF name (`UNASKED_COOKIE`); one that shows a sign-in (the sign-in path's).
 */
export function visitorChoices(
  loaded: StoredCookie[],
  closed: StoredCookie[],
  guest: string[],
  loginCookies?: string[],
  rotating: string[] = [],
): StoredCookie[] {
  const key = (c: StoredCookie) => [c.name, c.domain.toLowerCase(), c.path, c.value].join("\0");
  const had = new Set(loaded.map(key));
  return closed.filter(
    (c) =>
      c.value &&
      !had.has(key(c)) &&
      !rotating.includes(c.name) &&
      !UNASKED_COOKIE.test(c.name) &&
      !signInCookies([c], loginCookies, guest).length,
  );
}

/**
 * The names of the cookies the site gives anew on every load: the page's load changed the value the
 * window opened with, or a signed-out visit (`given`) got another value than the window's load did. A
 * value the site gives every visitor alike (a consent kept "pending") is neither.
 */
export function rotatingCookies(opened: StoredCookie[], loaded: StoredCookie[], given: Map<string, string>): string[] {
  const same = (a: StoredCookie, b: StoredCookie) =>
    a.name === b.name && a.domain.toLowerCase() === b.domain.toLowerCase() && a.path === b.path;
  return loaded
    .filter((c) => {
      const before = opened.find((o) => same(o, c));
      return (before !== undefined && before.value !== c.value) || (given.has(c.name) && given.get(c.name) !== c.value);
    })
    .map((c) => c.name);
}

/** Chrome's longest cookie lifetime: what a kept cookie the site gave no expiry lives in the profile. */
const KEPT_S = 400 * 24 * 60 * 60;

/**
 * What a window that kept something and saw no sign-in says it kept. `account`: the kept names that
 * may carry an account (`mayCarryAccount`), which are never called a consent: a sign-in by a cookie
 * name api-anything does not know looks the same.
 */
export const keptNote = (site: string, kept: string[], account: string[] = []) =>
  account.length
    ? `no sign-in seen; kept what the site set while the window was open (${kept.join(", ")}), and calls of ${site} now send it: ${account.join(", ")} may carry an account`
    : `no sign-in seen; kept what the site set while the window was open (${kept.join(", ")}), and calls of ${site} now send it. It may record a cookie consent or a cleared challenge, or be a tracker api-anything does not know: it does not show that anyone chose anything`;

/** The `next` of a window that kept something and saw no sign-in, for each thing the user may have done there. */
export const keptNext = (site: string, account: string[], how: string) =>
  account.length
    ? `ask the user what they did in the window. If they answered a consent page or cleared a challenge, retry the call. If they signed in, api-anything did not recognize the sign-in cookie: list the one of ${account.join(", ")} that is it in ${site}'s spec loginCookies, then ${how}`
    : `retry the call: what the window kept reaches it. If it meets the same page again, nothing kept answered it: ask the user to make the choice on the site's page, then ${how}. If the user signed in there and calls still say auth, ${site}'s login cookie is named like a visitor's: list its name in the spec's loginCookies, then ${how}`;

export const acceptCommand = (site: string, url: string) =>
  `api-anything login ${sameLogin(site, url)} --window --accept-confirms`;

/** The step after a declined confirm(): what the site asked is the person's to agree to, so it is never an agent's call. */
const confirmNext = (acceptWith: string) =>
  `The site asked something with a confirm(), which the window declined and which may be what stopped the sign-in: ask the user to run in a terminal: ${acceptWith}`;

/** A declined dialog in an answer, which an agent may read: never the page's text or its address. */
const dialogKind = (d: WindowDialog) =>
  d.type === "prompt"
    ? "a prompt()"
    : d.tooOften
      ? "a confirm() the site kept showing"
      : d.ownSite
        ? "a confirm() the site showed"
        : d.origin === "null"
          ? "a confirm() of a page or frame it could not identify"
          : "a confirm() of another site's page or frame";

const declinedToo = (w: Pick<WindowLogin, "declined">) =>
  w.declined ? `; the window declined ${w.declined.join(" and ")}` : "";

/**
 * What the terminal says of a dialog the window answered. `show`: a person reads it, so it quotes the
 * page; page text is not for an agent. Without the characters that could steer a terminal, and with no
 * double quote, real or look-alike: text that could end the quotation would pass for api-anything's own.
 */
export function dialogNote(site: string, url: string, d: WindowDialog, show: boolean): string {
  const text = d.message
    .replace(/\s+/g, " ")
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, "")
    .replace(/["\u201c-\u201f\u2033\u2036\u02ba\u02ee\u3003\u301d-\u301f\uff02]|'{2,}/g, "'")
    .trim();
  const said = show && text ? ` "${text.length > 200 ? `${text.slice(0, 200)}…` : text}"` : "";
  const what = `${d.ownSite ? "The site" : d.origin === "null" ? "A page or frame api-anything could not identify" : `Another site (${d.origin})`} showed a ${d.type}()${said}, and the window ${d.accepted ? "accepted" : "declined"} it.`;
  if (d.accepted) return what;
  if (d.type === "prompt") return `${what} The window cannot answer one.`;
  if (d.tooOften) return `${what} The site asked too often in a row.`;
  return d.ownSite
    ? `${what} To accept what ${site} asks, close the window and run: ${acceptCommand(site, url)}`
    : `${what} --accept-confirms accepts only the site's own.`;
}

/** What a window that counted answers, over MCP and on the CLI alike. `how`: how to open the window again. */
export function windowAnswer(site: string, w: Extract<WindowLogin, { ok: true }>, how: string) {
  return {
    ok: true as const,
    site,
    source: "window",
    cookies: cookieNames(w.cookies),
    loggedIn: !w.kept,
    renewed: w.renewed,
    ...(w.kept
      ? {
          kept: w.kept,
          warning: `${keptNote(site, w.kept, w.account)}${declinedToo(w)}`,
          next: `${keptNext(site, w.account ?? [], how)}${w.acceptWith ? `. ${confirmNext(w.acceptWith)}` : ""}`,
        }
      : {}),
  };
}

/** What a login by import answers, over MCP and on the CLI alike. The CLI adds the browser's signed-in account. */
export function importAnswer(site: string, url: string, r: Imported) {
  const warning = importWarning(url, r);
  return {
    ok: true as const,
    site,
    source: r.source,
    ...(r.source !== "file" ? { profile: `${r.browser}/${r.profile}` } : {}),
    ...(r.name ? { profileName: r.name } : {}),
    cookies: cookieNames(r.cookies),
    loggedIn: r.signedIn,
    renewed: r.renewed,
    ...(warning ? { warning } : {}),
  };
}

/**
 * What `login --window` answers with API_ANYTHING_CDP_SESSIONS=user, over MCP and on the CLI alike:
 * nothing was opened. The user's own specs run in the attached browser's own context, so they sign
 * in, clear a challenge or answer a consent page there, in a tab of their own.
 */
export function ownBrowserLogin(site: string) {
  // asked for after a wall: what the user cleared in their own tab counts, as after a window
  clearCoolDown(site);
  clearRecoveryHold(site);
  if (browseMode() && !attached())
    return {
      ok: true as const,
      site,
      source: "browser",
      opened: false,
      reason: BROWSE_NO_WINDOW(),
      next: browseNoWindowNext(site),
    };
  return { ok: true as const, site, source: "browser", opened: false, reason: NO_WINDOW, next: noWindowNext(site) };
}
const BROWSE_NO_WINDOW = () =>
  "no window was opened: with API_ANYTHING_BROWSE, tier-2 fetches run in the Chrome the user is signed into, and there is no sign-in window of api-anything's own";
const browseNoWindowNext = (site: string) =>
  `ask the user to sign in to ${site} (or clear what its page asks) in the Chrome they are signed into; then retry the call. To use api-anything's own browser window instead, unset API_ANYTHING_BROWSE`;
const NO_WINDOW =
  "no window was opened: with API_ANYTHING_CDP_SESSIONS=user, calls of the user's own specs run in the attached browser's own context and use the sign-ins it holds";
const noWindowNext = (site: string) =>
  `ask the user to sign in to ${site} (or clear what its page asks) in that browser, in a tab of their own; then retry the call. A spec pulled from the catalog never runs there: for one, unset API_ANYTHING_CDP and run api-anything login ${site} --window`;

/**
 * The visible-window sign-in. It counts only when login cookies appear or change while the window is
 * open (guest names aside), since a profile that already held them proves nothing: they may be the
 * ones the site has signed out. Only then is the jar replaced. With no sign-in, the cookies the
 * visitor changed after the page loaded (`visitorChoices`: a consent answered) are added to the jar,
 * and nothing else of the profile; with none of those either, the stored session stays.
 * `publicOnly`: an address an agent gave over MCP, whose probe asks only public addresses.
 * `acceptConfirms`, `onDialog`: as `login` in browser.ts takes them.
 * Attached (API_ANYTHING_CDP), the window is a tab of api-anything's own context in that browser,
 * started with the stored session where the profile would hold it, so the same rules see the same
 * cookies; what is kept reaches the next attached runs from the jar.
 */
export async function windowLogin(
  site: string,
  url: string,
  o: {
    loginCookies?: string[];
    waitForEnter?: boolean;
    publicOnly?: boolean;
    signal?: AbortSignal;
    acceptConfirms?: boolean;
    onDialog?: (d: WindowDialog) => void;
  } = {},
): Promise<WindowLogin> {
  // the callers answer `ownBrowserLogin` first: a window here would sign in to a context no own spec runs in
  if (browseMode() && !attached()) throw new AttachError(BROWSE_NO_WINDOW(), browseNoWindowNext(site));
  if (userSessions()) throw new AttachError(NO_WINDOW, noWindowNext(site));
  // an attached window that would be refused (nothing at the endpoint) sends nothing to the site
  if (attached()) await attachEndpoint();
  const given = new Map<string, string>();
  const guest = await knownGuests(
    site,
    url,
    o.loginCookies,
    undefined,
    o.publicOnly ? publicAddress : undefined,
    given,
  );
  const asked: Pick<WindowLogin, "declined" | "acceptWith"> = {};
  const { opened, loaded, closed } = await login({
    url,
    acceptConfirms: o.acceptConfirms,
    onDialog: (d) => {
      if (!d.accepted) asked.declined = union(asked.declined, [dialogKind(d)]);
      if (d.type === "confirm" && d.ownSite && !o.acceptConfirms) asked.acceptWith = acceptCommand(site, url);
      o.onDialog?.(d);
    },
    profileDir: profileDir(),
    waitForEnter: o.waitForEnter,
    ...(o.signal ? { signal: o.signal } : {}),
    ...(attached() ? { jar: loadSession(site).cookies } : {}),
  });
  // the user had the site open: a challenge cleared there counts even with no sign-in
  clearCoolDown(site);
  clearRecoveryHold(site);
  const renewed = renewedSignIn(opened, closed, o.loginCookies, guest);
  if (renewed.length && loggedIn(closed, o.loginCookies, guest)) {
    withLock(sessionFile(site), () => {
      const s = loadSession(site);
      saveSession(site, { ...s, cookies: closed, source: "window", guestCookies: union(s.guestCookies, guest) });
    });
    return { ok: true, cookies: closed, renewed, ...asked };
  }
  const chosen = visitorChoices(loaded, closed, guest, o.loginCookies, rotatingCookies(opened, loaded, given));
  if (chosen.length) {
    mergeCapture(site, chosen);
    // api-anything's own profile drops a cookie with no expiry when the browser closes, as it does after
    // the window: one the window kept is given a lifetime there, so tiers 2 and 3 carry it as tier 1 does.
    // Only those: the profile is no copy of the jar. Attached, the jar seeds every run.
    const lasting = chosen.filter((c) => !(c.expires > 0));
    if (lasting.length && !attached() && browserAvailable()) {
      const until = Math.floor(Date.now() / 1000) + KEPT_S;
      await addCookiesToProfile(
        lasting.map((c) => ({ ...c, expires: until })),
        profileDir(),
      ).catch(() => {
        // an open browser elsewhere, a locked profile: tier 1 still sends it
      });
    }
    const kept = cookieNames(chosen);
    return {
      ok: true,
      cookies: closed,
      renewed: [],
      kept,
      account: kept.filter((n) => mayCarryAccount(n, o.loginCookies, guest)),
      ...asked,
    };
  }
  const held = cookieNames(signInCookies(opened, o.loginCookies, guest));
  const visitors = guest.filter((n) => closed.some((c) => c.name === n));
  const reason = held.length
    ? `no new sign-in: the window already held ${held.join(", ")} when it opened and none changed, which proves nothing (the site may have ended that sign-in)`
    : `no sign-in seen: no login cookie appeared while the window was open${visitors.length ? ` (${visitors.join(", ")} every visitor is given does not count)` : ""}`;
  return {
    ok: false,
    cookies: closed,
    reason: `${reason}${declinedToo(asked)}; the stored session is unchanged`,
    ...asked,
  };
}

/** The `next` for a window sign-in that did not count. */
export const windowRetry = (site: string, how: string, acceptWith?: string) =>
  `${acceptWith ? `${confirmNext(acceptWith)}. Otherwise ` : ""}sign in completely in the window (2FA included), then close it: ${how}. If you did sign in and this repeats, ${site}'s login cookie is named like a visitor's: list its name in the spec's loginCookies`;

/**
 * The site a logout argument means and the registrable domain its cookies are on. A site or session
 * of that very name first (the names `status` and a seal error list), then what `login` would have
 * named the same argument; a name that is neither throws. No domain when nothing says it: a name that
 * is no domain itself, whose spec is missing or cannot be read.
 */
function logoutTarget(target: string): { site: string; domain?: string; origins?: string[] } {
  if (/^[a-z0-9][a-z0-9._-]*$/i.test(target)) {
    const name = safeName(target);
    // a corrupt spec must not prevent logging out a domain-named site
    const spec = specOf(name);
    const baseUrl = spec?.baseUrl;
    // where the spec's pages are: a token they store is kept per origin, port included
    const origins = spec ? [spec.baseUrl, ...spec.operations.flatMap((o) => [o.trigger.url, o.request.url])] : [];
    if (baseUrl || existsSync(sessionFile(name))) {
      let host: string | undefined;
      try {
        if (baseUrl) host = new URL(baseUrl).hostname;
      } catch {
        // a baseUrl that is no URL: the name is all there is
      }
      // `login` names a new site after its host; a name with no dot is no host
      host ??= name.includes(".") ? name : undefined;
      return { site: name, ...(host ? { domain: siteOf(host.toLowerCase()), origins } : {}) };
    }
  }
  try {
    const t = resolveLoginTarget(target);
    return { site: t.site, domain: hostOf(t.url), origins: [t.url] };
  } catch (e) {
    // a corrupt spec under a domain's own name: the domain is still logged out
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(target)) throw e;
    const name = safeName(target).replace(/^www\./, "");
    return { site: name, domain: siteOf(name) };
  }
}

/** What a logout did. */
export interface LoggedOut {
  /** the site logged out, as `login` names it */
  site: string;
  /** a stored session was there, and was removed */
  session: boolean;
  /** the site in api-anything's browser profile: cleared (cookies and page storage), its cookies only, none there to clear, or still there */
  profile: "cleared" | "cookies-cleared" | "none" | "kept";
  /** why the profile kept them, or what clearing them left there */
  why?: string;
  /** API_ANYTHING_CDP_SESSIONS=user: what the attached browser, whose sign-in is the user's own, still holds */
  browser?: string;
  /** what to run instead, when the site's domain was not known */
  next?: string;
}

// the storage of the site's origins could not be cleared: the answer must not say more than the cookies
const STORAGE_LEFT =
  "the site's cookies were cleared from api-anything's browser profile, and only they: what its pages stored there (localStorage, IndexedDB) could not be cleared, and a browser run can read a token kept there back into a session";

/**
 * logout: remove the jar, the saved captures (copies of a run's cookies) and the site's cookies in
 * the profile. It reads no sealed file, so it needs no key. It says when the profile kept the cookies:
 * another process holds it, the browser did not start, none is found here, or the site's domain is not
 * known. `cleared` when the site's cookies and its origins' page storage both were; `cookies-cleared`
 * when the storage could not be.
 */
export async function logout(target: string): Promise<LoggedOut> {
  const out = await loggedOut(target);
  // the user's own context is never cleared: the next call of their own spec there is signed in as before
  return userSessions()
    ? {
        ...out,
        browser: `the browser api-anything is attached to keeps its own sign-in (API_ANYTHING_CDP_SESSIONS=user), and calls of your own specs still use it: sign out of ${out.site} in that browser to end it`,
      }
    : out;
}

async function loggedOut(target: string): Promise<LoggedOut> {
  const { site, domain, origins } = logoutTarget(target);
  const file = sessionFile(site);
  // removed, not overwritten with an empty jar: a sealed file whose key is lost must still be resettable
  const session = withLock(file, () => {
    const had = existsSync(file);
    rmSync(file, { force: true });
    // a run of this process or another that began before now writes none of what it brings back
    recordLogout(site);
    return had;
  });
  dropCaptures();
  clearRecoveryHold(site);
  // the next attached run starts from the empty jar anyway; one open now must not keep the sign-in meanwhile
  if (domain && attached()) await forgetAttachedSite(domain).catch(() => {});
  if (!existsSync(profileDir())) return { site, session, profile: "none" };
  // which cookies are the site's is unknown: none only when the profile holds no sign-in of any site
  if (!domain)
    return profileSignedIn([])
      ? {
          site,
          session,
          profile: "kept",
          why: `the domain of ${site} is not known here (it has no spec that can be read), so its cookies could not be told from another site's`,
          next: "name the domain it signs in on, which clears that domain's cookies from the profile: api-anything logout <domain>",
        }
      : { site, session, profile: "none" };
  // not cleared: kept unless the profile, read offline, holds no cookie of the site that could carry an account
  const left = (why: string): LoggedOut =>
    profileSignedIn([domain]) ? { site, session, profile: "kept", why } : { site, session, profile: "none" };
  if (!browserAvailable()) return left("no Chromium browser was found here to open the profile with");
  try {
    const storage = await clearProfileSite(domain, profileDir(), origins);
    return storage
      ? { site, session, profile: "cleared" }
      : { site, session, profile: "cookies-cleared", why: STORAGE_LEFT };
  } catch (e) {
    return left((e as Error).message.split("\n")[0]!);
  }
}

/** Cookie NAMES only, for printing — values are never logged. */
export const cookieNames = (cookies: StoredCookie[]): string[] => [...new Set(cookies.map((c) => c.name))].sort();
