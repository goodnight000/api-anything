/**
 * `API_ANYTHING_CDP`: the browser tiers in a Chromium the user started with a DevTools port on this
 * machine, instead of one api-anything launches. A DevTools endpoint is full control of a browser,
 * so only a loopback one is used, and nothing is looked for unless the setting asks: unset, nothing
 * here runs; `chrome` reads the port the user's running Chrome wrote down.
 * `API_ANYTHING_CDP_SESSIONS=user`: the user's own specs run in that browser's own context, with the
 * sign-ins it holds, instead of a context of api-anything's own.
 */
import { lookup } from "node:dns/promises";
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import { isIP } from "node:net";
import { homedir, userInfo } from "node:os";
import { isAbsolute, join, posix, win32 } from "node:path";

/** The attached browser could not be used; nothing was sent through it. `next` says what to do. */
export class AttachError extends Error {
  constructor(
    message: string,
    readonly next: string,
  ) {
    super(message);
    this.name = "AttachError";
  }
}

/** The setting, as written, or undefined when it is not set. */
export const attachSetting = (env: NodeJS.ProcessEnv = process.env): string | undefined =>
  env.API_ANYTHING_CDP?.trim() || undefined;

/** Whether the browser tiers attach to a running browser instead of launching api-anything's own. */
export const attached = (env: NodeJS.ProcessEnv = process.env): boolean => !!attachSetting(env);

const switchedOn = (raw: string | undefined): boolean => {
  const v = raw?.trim().toLowerCase();
  return !!v && v !== "0" && v !== "false" && v !== "off" && v !== "no";
};

/**
 * `API_ANYTHING_CODEX`: tier-2 page fetches of the user's own read operations through the Chrome
 * the ChatGPT extension (`com.openai.codexextension`) is connected to. Unset, off, or
 * `0`/`false`/`no`: not used.
 */
export const codexMode = (env: NodeJS.ProcessEnv = process.env): boolean => switchedOn(env.API_ANYTHING_CODEX);

/**
 * `API_ANYTHING_BROWSE`: tier-2 page fetches of the user's own read operations through the Chrome the
 * OpenCode Browse extension is connected to. `API_ANYTHING_CODEX` selects the ChatGPT extension
 * bridge instead. Unset, off, or `0`/`false`/`no`: not used.
 */
export const browseMode = (env: NodeJS.ProcessEnv = process.env): boolean =>
  codexMode(env) || switchedOn(env.API_ANYTHING_BROWSE);

/** Which extension bridge the settings select: the ChatGPT extension, or OpenCode Browse by default. */
export const bridgeBackend = (env: NodeJS.ProcessEnv = process.env): "codex" | "opencode" =>
  codexMode(env) ? "codex" : "opencode";

/** The setting that turned the extension bridge on: for refusal messages and their `next`. */
export const bridgeEnv = (env: NodeJS.ProcessEnv = process.env): string =>
  bridgeBackend(env) === "codex" ? "API_ANYTHING_CODEX" : "API_ANYTHING_BROWSE";

/** The bridge's name in messages: the ChatGPT extension or OpenCode Browse. */
export const bridgeName = (env: NodeJS.ProcessEnv = process.env): string =>
  bridgeBackend(env) === "codex" ? "ChatGPT extension bridge" : "OpenCode Browse bridge";

/** `API_ANYTHING_BROWSE_BIN`: the `browse` CLI to run (default: `browse` on PATH). */
export const browseBinary = (env: NodeJS.ProcessEnv = process.env): string | undefined =>
  env.API_ANYTHING_BROWSE_BIN?.trim() || undefined;

/** What is wrong with the browser-backend settings before anything runs: more than one at once. */
export function browseRefusal(env: NodeJS.ProcessEnv = process.env): AttachError | undefined {
  const opencode = switchedOn(env.API_ANYTHING_BROWSE);
  const codex = switchedOn(env.API_ANYTHING_CODEX);
  if (!opencode && !codex) return undefined;
  if (opencode && codex)
    return new AttachError(
      "API_ANYTHING_BROWSE and API_ANYTHING_CODEX are both set: api-anything uses one browser backend at a time",
      "unset one of them, then retry",
    );
  if (attached(env))
    return new AttachError(
      `API_ANYTHING_CDP and ${codex ? "API_ANYTHING_CODEX" : "API_ANYTHING_BROWSE"} are both set: api-anything uses one browser backend at a time`,
      "unset one of them, then retry",
    );
  return undefined;
}

/** What a browser run the extension bridge cannot do answers: only tier-2 fetches of the user's own reads. */
export const browseOnlyRefusal = (what: string, env: NodeJS.ProcessEnv = process.env) =>
  new AttachError(
    `${what} is not available with ${bridgeEnv(env)}: the ${bridgeName(env)} only runs tier-2 page fetches of the user's own read operations in the Chrome the user is signed into`,
    `unset ${bridgeEnv(env)} to use api-anything's own browser for captures, logins and other browser runs`,
  );
const START =
  "start a Chromium browser with --remote-debugging-port=9222 and --user-data-dir set to a directory of its own, then set API_ANYTHING_CDP=http://127.0.0.1:9222; or unset API_ANYTHING_CDP";

/** where Chrome 144 and later let the user open a DevTools endpoint on the browser they are running */
const INSPECT = "chrome://inspect/#remote-debugging";
const TURN_ON = `open ${INSPECT} in Chrome (144 or later) and turn on "Allow remote debugging for this browser instance", then retry`;

/** What an own-profile action answers while attached: api-anything's profile is not the browser in use. */
export const ownProfileRefused = (what: string) =>
  new AttachError(
    `${what} uses api-anything's own browser profile, which is not opened while API_ANYTHING_CDP is set`,
    "unset API_ANYTHING_CDP to use api-anything's own browser profile",
  );

/**
 * What a hint that sends the user to the sign-in window adds while attached: the window is a tab of
 * api-anything's own context in the browser they run, not a window of api-anything's own browser.
 */
export const windowWhere = (env: NodeJS.ProcessEnv = process.env): string =>
  attached(env) ? " (a new window of the browser the user runs, API_ANYTHING_CDP)" : "";

const sessionsSetting = (env: NodeJS.ProcessEnv) => env.API_ANYTHING_CDP_SESSIONS?.trim().toLowerCase() || undefined;

/**
 * Whether the user's own specs run in the attached browser's own context, with the sign-ins it holds
 * (`API_ANYTHING_CDP_SESSIONS=user`), instead of a context of api-anything's own. Never throws: what
 * is wrong with the setting is `sessionsRefusal`'s to say, before a browser is opened.
 */
export const userSessions = (env: NodeJS.ProcessEnv = process.env): boolean =>
  attached(env) && sessionsSetting(env) === "user";

/** What is wrong with `API_ANYTHING_CDP_SESSIONS`: a value that is neither mode, or `user` with no browser to attach to. */
export function sessionsRefusal(env: NodeJS.ProcessEnv = process.env): AttachError | undefined {
  const raw = sessionsSetting(env);
  if (!raw || raw === "guest") return undefined;
  if (raw !== "user")
    return new AttachError(
      "API_ANYTHING_CDP_SESSIONS is neither user nor guest",
      "set API_ANYTHING_CDP_SESSIONS=user (your own specs run in the attached browser's own context, with its sign-ins) or guest (a context of api-anything's own, the default); or unset it",
    );
  if (!attached(env))
    return new AttachError(
      "API_ANYTHING_CDP_SESSIONS=user needs a browser to attach to, and API_ANYTHING_CDP is not set",
      `set API_ANYTHING_CDP=chrome (the Chrome you are running, with remote debugging turned on at ${INSPECT}) or to a DevTools address; or unset API_ANYTHING_CDP_SESSIONS`,
    );
  return undefined;
}

/**
 * What a guarded run answers in the user's own context: learning or sending a write through its
 * page, or a read whose steps act on the page (`acting`). A guard there is on api-anything's own tab
 * and nothing else, so it cannot be promised: a tab the page opens sends its first requests before
 * the browser reports it, and the page can hand a request to a service worker of the profile or to
 * another tab of the user's, which no guard of api-anything's may touch.
 */
export const unguardedRefused = (write: boolean) =>
  new AttachError(
    `${write ? "learning or sending a write through its page" : "a read whose steps click, fill or press"} is refused in the user's own context of the attached browser (API_ANYTHING_CDP_SESSIONS=user): the guard there covers api-anything's own tab, not a tab that page opens before the browser reports it, nor what the page hands to a service worker or to another tab of the user's`,
    "run it with API_ANYTHING_CDP_SESSIONS unset: api-anything's own context in that browser is guarded whole, and carries the session stored for the site (what an earlier call in the user's context copied, or api-anything login <site>)",
  );

/**
 * "ask the user to run api-anything login <login> --window", as a hint that sends the user to the
 * sign-in window begins. With API_ANYTHING_CDP_SESSIONS=user there is no window to open: the user's
 * own specs run in the browser's own context, so the page is cleared in a tab of the user's.
 */
export const askWindow = (login: string, env: NodeJS.ProcessEnv = process.env): string =>
  userSessions(env)
    ? "ask the user to open the page in a tab of their own in the browser api-anything is attached to (API_ANYTHING_CDP_SESSIONS=user: their own specs run in that browser's own context, so no window is opened)"
    : `ask the user to run api-anything login ${login} --window${windowWhere(env)}`;

/**
 * How to learn a page once the window got the user past its wall (`again`: the same learning again).
 * Attached, `capture`'s and `learn_site`'s runs (`what`) start with none of the site's stored cookies,
 * so they would meet the wall again; `add`'s runs for the user's own site carry what the window kept.
 * `own`: the learning is the user's own (`capture`), which with API_ANYTHING_CDP_SESSIONS=user runs
 * in the browser's own context, where what they cleared in a tab of theirs counts.
 */
export const learnAgain = (again: string, what: string, site = "<site>", op = "<op>", own = false): string => {
  if (!attached()) return again;
  if (!userSessions())
    return `learn it with api-anything add ${site} ${op} --trigger <url> --example k=v instead: its runs in the attached browser carry what the window kept, and ${what}'s start with none of it`;
  return own
    ? again
    : `learn it with api-anything add ${site} ${op} --trigger <url> --example k=v instead: its runs are in the browser's own context, where what the user cleared counts, and ${what}'s are signed out in a context of api-anything's own`;
};

const firstLine = (e: unknown) => (e as Error).message.split("\n")[0];

const loopback = (ip: string) => (isIP(ip) === 4 ? ip.startsWith("127.") : ip === "::1" || /^::ffff:127\./i.test(ip));

/**
 * The directory of this OS user's attach locks: `.api-anything-locks` in the user's home directory as
 * the OS records it (the password database, or the profile directory on Windows), 0700. Nothing of the
 * process's environment moves it: an MCP service and a shell of one user with other TMPDIR, HOME or
 * API_ANYTHING_HOME values would otherwise take two locks for one browser. A shared directory (the
 * temp directory on Linux) would let one user's lock shut another out (seen: "unable to open database
 * file" on every attached call). Throws AttachError when what is there is not a directory of this
 * user's alone. Windows has no uid; the profile directory is the user's own.
 */
function lockDir(): string {
  const noHome = (why: string) =>
    new AttachError(
      `the attach lock has no place: ${why}`,
      "run api-anything as an OS user whose home directory exists and is an absolute path, or unset API_ANYTHING_CDP",
    );
  let home: string;
  try {
    home = userInfo().homedir;
  } catch (e) {
    throw noHome(`this OS user has no home directory (${firstLine(e)})`);
  }
  // an empty or relative home would put the lock wherever the process started: two locks for one browser
  if (!isAbsolute(home))
    throw noHome(`this OS user's home directory is ${home ? `"${home}", not an absolute path` : "empty"}`);
  const dir = join(home, ".api-anything-locks");
  const uid = process.getuid?.();
  const refused = (why: string) =>
    new AttachError(
      `${dir}, where api-anything keeps the lock that lets one of its processes at a time use an attached browser, is not a directory of this user's alone: ${why}`,
      `remove ${dir}, then retry`,
    );
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw noHome(`the home directory ${home} does not exist`);
    if (code !== "EEXIST") throw refused((e as Error).message);
  }
  const s = lstatSync(dir);
  if (!s.isDirectory()) throw refused("it is not a directory");
  if (uid === undefined) return dir;
  if (s.uid !== uid) throw refused(`another user (uid ${s.uid}) owns it`);
  if (s.mode & 0o077) throw refused(`other users may use it (mode ${(s.mode & 0o777).toString(8)})`);
  return dir;
}

/**
 * The lock one api-anything process holds while it is attached to the browser at `host` (host:port).
 * Per OS user, not under a home: two processes driving one browser see each other's tabs as the
 * browser's own and answer their dialogs, whichever home each runs from. Throws AttachError (above).
 */
export const attachLock = (host: string) => join(lockDir(), `api-anything-cdp-${host.replace(/[^\w.-]/g, "_")}`);

/** What a lock that could not be opened or held is (`claim` threw): a refusal with nothing sent. */
export const lockRefused = (host: string, file: string, e: unknown) =>
  new AttachError(
    `the lock that lets one api-anything process at a time use the browser at ${host} (API_ANYTHING_CDP) could not be opened: ${file}: ${(e as Error).message.split("\n")[0]}`,
    `check that ${file} is this user's own file and can be written (remove it if it is not, while no api-anything process uses that browser), then retry`,
  );

/** How long attaching may take: the endpoint's answer, then the connection. */
export const ATTACH_MS = 5000;
/** How long the user has to answer Chrome's prompt: Chrome asks them to allow each new connection to the endpoint it opened itself. */
export const ATTACH_PROMPT_MS = 30_000;

/** Whether the endpoint is the one the user's running Chrome opened itself (`API_ANYTHING_CDP=chrome`), found from its file. */
export const discovered = (env: NodeJS.ProcessEnv = process.env): boolean =>
  attachSetting(env)?.toLowerCase() === "chrome";

/**
 * Chrome's default user data directory for this OS user, where a Chrome with remote debugging on
 * writes `DevToolsActivePort`: the paths of Chromium's chrome_paths_{mac,linux,win}, as Puppeteer's
 * `channel` connection (what Chrome's own DevTools MCP server uses) resolves them.
 */
export function chromeUserDataDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home = homedir(),
): string {
  if (platform === "win32")
    return win32.join(env.LOCALAPPDATA || win32.join(home, "AppData", "Local"), "Google", "Chrome", "User Data");
  if (platform === "darwin") return posix.join(home, "Library", "Application Support", "Google", "Chrome");
  return posix.join(env.CHROME_CONFIG_HOME || env.XDG_CONFIG_HOME || posix.join(home, ".config"), "google-chrome");
}

/** Whether a Chrome holds the user data directory: its singleton lock (a symlink, a lock file on Windows) is there. */
function chromeRunning(dir: string): boolean {
  return ["SingletonLock", "lockfile"].some((name) => {
    try {
      lstatSync(join(dir, name));
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * The endpoint the user's running Chrome opened, from `DevToolsActivePort` in its default user data
 * directory: the port on its first line, the browser's socket path on its second. Nothing else of
 * the file is used, and the address is always 127.0.0.1. No HTTP request is made: this endpoint
 * serves no `/json/version`, and Chrome asks the user to allow the socket itself.
 */
function chromeEndpoint(env: NodeJS.ProcessEnv): string {
  const dir = chromeUserDataDir(env);
  const file = join(dir, "DevToolsActivePort");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES")
      throw new AttachError(
        `Chrome's DevToolsActivePort could not be read (${code}): ${file}`,
        "let the terminal or app that runs api-anything read Chrome's files (macOS: System Settings > Privacy & Security > Files & Folders), then retry; or set API_ANYTHING_CDP to a DevTools address",
      );
    if (!chromeRunning(dir))
      throw new AttachError(
        `Chrome is not running: its user data directory ${dir} holds no running browser's lock and no DevToolsActivePort (API_ANYTHING_CDP=chrome)`,
        `start Chrome, then ${TURN_ON}`,
      );
    throw new AttachError(
      `remote debugging is not turned on in Chrome: it is running, and ${file} is not there (API_ANYTHING_CDP=chrome)`,
      TURN_ON,
    );
  }
  const [port, path] = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const n = /^\d{1,5}$/.test(port ?? "") ? Number(port) : 0;
  if (n < 1 || n > 65535 || !/^\/devtools\/browser\/[\w-]+$/.test(path ?? ""))
    throw new AttachError(
      `Chrome's DevToolsActivePort does not hold a port and a browser socket path (/devtools/browser/<id>): ${file}`,
      `turn remote debugging off and on again at ${INSPECT}, then retry; or set API_ANYTHING_CDP to a DevTools address`,
    );
  return `ws://127.0.0.1:${n}${path}`;
}

/**
 * What a connection to the endpoint Chrome opened that failed is: nothing listening there (Chrome
 * quit, or remote debugging was turned off, and the file stayed), or a socket Chrome did not let
 * through, which is the user declining its prompt or leaving it unanswered. Nothing was sent.
 */
export function chromeRefused(host: string, e: unknown, env: NodeJS.ProcessEnv = process.env): AttachError {
  const why = firstLine(e);
  if (!/ECONNREFUSED/.test(why))
    return new AttachError(
      `Chrome did not allow the connection to ${host} (API_ANYTHING_CDP=chrome): ${why}`,
      `Chrome asks to allow each new debugging connection: choose Allow in its prompt within ${ATTACH_PROMPT_MS / 1000} s of the call, then retry. A tab of yours that shows a dialog (an alert, a confirm) holds the connection too: answer it first`,
    );
  return chromeRunning(chromeUserDataDir(env))
    ? new AttachError(
        `remote debugging is not turned on in Chrome: nothing listens at ${host}, the port its DevToolsActivePort names (API_ANYTHING_CDP=chrome)`,
        TURN_ON,
      )
    : new AttachError(
        `Chrome is not running: nothing listens at ${host}, the port its DevToolsActivePort names (API_ANYTHING_CDP=chrome)`,
        `start Chrome, then ${TURN_ON}`,
      );
}

/**
 * The browser's DevTools WebSocket address, every check passed; throws AttachError having connected to
 * nothing but this machine's loopback. The host is resolved once and the address it resolved to is
 * the one connected to, as is the one the browser names for its socket, so no later answer of DNS or
 * of the endpoint can lead elsewhere.
 */
export async function attachEndpoint(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const raw = attachSetting(env);
  if (!raw) throw new AttachError("API_ANYTHING_CDP is not set", START);
  if (discovered(env)) return chromeEndpoint(env);
  let url: URL | undefined;
  try {
    url = new URL(raw);
  } catch {
    /* refused below */
  }
  if (!url || (url.protocol !== "http:" && url.protocol !== "ws:"))
    throw new AttachError(
      "API_ANYTHING_CDP is not a DevTools address: set it to http://127.0.0.1:<port> (or the browser's ws:// address), or to chrome for the Chrome you are running",
      START,
    );
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host)
    ? [host]
    : await lookup(host, { all: true }).then(
        (r) => r.map((a) => a.address),
        () => [],
      );
  if (!addresses.length || !addresses.every(loopback))
    throw new AttachError(
      `API_ANYTHING_CDP must be this machine's loopback address (127.0.0.1, [::1] or localhost), not ${url.host}: a DevTools endpoint is full control of a browser`,
      START,
    );
  // a browser listens on one of them (Chrome on 127.0.0.1, which "localhost" may list after ::1)
  const port = url.port || "80";
  let at = "";
  let socket: unknown;
  let cause = "";
  for (const ip of addresses) {
    at = `${isIP(ip) === 6 ? `[${ip}]` : ip}:${port}`;
    try {
      const res = await fetch(`http://${at}/json/version`, {
        signal: AbortSignal.timeout(ATTACH_MS),
        redirect: "error",
      });
      socket = ((await res.json()) as { webSocketDebuggerUrl?: unknown }).webSocketDebuggerUrl;
      cause = "";
      break;
    } catch (e) {
      cause = (e as { cause?: { code?: string } }).cause?.code ?? (e as Error).name;
    }
  }
  if (cause) throw new AttachError(`nothing answers as a browser at ${url.host} (API_ANYTHING_CDP): ${cause}`, START);
  if (url.protocol === "ws:") return `ws://${at}${url.pathname}`;
  let ws: URL | undefined;
  try {
    ws = typeof socket === "string" ? new URL(socket) : undefined;
  } catch {
    /* refused below */
  }
  if (ws?.protocol !== "ws:")
    throw new AttachError(`${at} (API_ANYTHING_CDP) answers, but not as a Chromium DevTools endpoint`, START);
  return `ws://${at}${ws.pathname}`;
}
