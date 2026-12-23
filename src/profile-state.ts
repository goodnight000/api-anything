/** Offline sign-in caution for api-anything's own Chrome profile. Reads cookie hosts and names, never values. */
import { closeSync, lstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { siteOf } from "./domain.js";
import { profileDir } from "./heal.js";
import { mayCarryAccount } from "./session.js";
import { openReadOnly } from "./sqlite.js";

/** Whether `path` may be there: only ENOENT says no. `nonempty`: an empty file does not count. */
function present(path: string, nonempty = false): boolean {
  try {
    const stat = lstatSync(path);
    return !nonempty || !stat.isFile() || stat.size > 0;
  } catch (e) {
    return !(e instanceof Error && "code" in e && e.code === "ENOENT");
  }
}

// Chrome picks between these by its own migration state, so a stale database can sit beside the live one: read every one.
const COOKIE_DBS = [
  ["Default", "Network", "Cookies"],
  ["Default", "Cookies"],
];

/**
 * The profile's cookie names by site, read once for many questions: `false` when there is no profile,
 * `true` when it cannot be read or may hold cookies its files lack (any site may be signed in).
 */
export type ProfileCookies = boolean | Map<string, string[]>;

/** Every cookie database of the profile, read once; see `ProfileCookies`. */
export function readProfileCookies(): ProfileCookies {
  const dir = profileDir();
  if (!present(dir)) return false;
  // A running Chrome (its lock is a link, or on Windows a file) may not have flushed new cookies yet.
  if (["SingletonLock", "lockfile"].some((name) => present(join(dir, name)))) return true;
  const files = COOKIE_DBS.map((parts) => join(dir, ...parts)).filter((file) => present(file));
  if (!files.length) return true;
  const bySite = new Map<string, string[]>();
  for (const file of files) if (!readNames(file, bySite)) return true;
  return bySite;
}

/**
 * Whether the profile may hold a sign-in on one of the hosts' sites (any site when there are none): a
 * cookie whose name is not known to be anonymous (`mayCarryAccount`), even an expired or empty one, since
 * values are never read; or a profile it cannot read. `cookies`: the profile as `readProfileCookies` read it.
 */
export function profileSignedIn(
  hosts: string[],
  loginCookies: string[] = [],
  guest: string[] = [],
  cookies: ProfileCookies = readProfileCookies(),
): boolean {
  if (typeof cookies === "boolean") return cookies;
  const login = (name: string) => mayCarryAccount(name, loginCookies, guest);
  const domains = new Set(hosts.map(siteOf));
  if (!domains.size) return [...cookies.values()].some((names) => names.some(login));
  return [...domains].some((d) => cookies.get(d)?.some(login) ?? false);
}

/** Whether the profile may hold any cookie of the url's site; false only when its files show none. */
export function profileHolds(url: string, cookies: ProfileCookies = readProfileCookies()): boolean {
  return typeof cookies === "boolean" ? cookies : cookies.has(siteOf(new URL(url).hostname));
}

/** Adds the file's cookie names to `bySite`; false when the file cannot be trusted to hold them all. */
function readNames(file: string, bySite: Map<string, string[]>): boolean {
  // A pending journal or WAL holds cookies the file lacks.
  if (present(`${file}-wal`, true) || present(`${file}-journal`, true)) return false;
  try {
    // SQLite creates -shm and -wal beside a WAL-mode database even read-only: its header says so, unopened.
    const header = Buffer.alloc(20);
    const fd = openSync(file, "r");
    try {
      if (readSync(fd, header, 0, header.length, 0) < header.length || header[18] === 2 || header[19] === 2)
        return false;
    } finally {
      closeSync(fd);
    }
    const db = openReadOnly(file);
    try {
      for (const { host_key, name } of db.prepare("SELECT host_key, name FROM cookies").iterate()) {
        if (typeof host_key !== "string" || typeof name !== "string") return false;
        const site = siteOf(host_key.replace(/^\./, ""));
        const names = bySite.get(site);
        if (names) names.push(name);
        else bySite.set(site, [name]);
      }
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
  return true;
}
