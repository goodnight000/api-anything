/**
 * Discovers the Chromium browsers and profiles on this machine that have any of the three
 * supported extensions installed (OpenCode Browse, ChatGPT, Claude in Chrome), and opens a URL
 * in one discovered profile. Discovery is read-only: it reads each browser's `Local State` and
 * profile `Extensions/<id>/<version>/manifest.json` (falling back to `Preferences`), and never
 * launches a browser until the caller opens a URL.
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const BROWSE_EXTENSION_ID = "mfnicocicmmlkpjnaffgihfjhdgjkdjg";
export const CODEX_EXTENSION_ID = "hehggadaopoacecdllhhajmbjkdcmajg";
export const CLAUDE_EXTENSION_ID = "fcoeoabgfenejglbffodgkkbkcdhcgfn";
export const CLAUDE_RECONNECT_URL = "https://clau.de/chrome/reconnect";

export type ExtensionKind = "browse" | "codex" | "claude";

export const EXTENSION_IDS: Record<ExtensionKind, string> = {
  browse: BROWSE_EXTENSION_ID,
  codex: CODEX_EXTENSION_ID,
  claude: CLAUDE_EXTENSION_ID,
};

/** One Chromium user-data directory to scan. `name` is the display name ("Google Chrome"). */
export interface ExtensionRoot {
  name: string;
  root: string;
}

/** One browser profile that has at least one supported extension installed. */
export interface ExtensionProfile {
  browser: string;
  profile: string;
  name?: string;
  email?: string;
  userDataDir: string;
  dir: string;
  /** kind -> installed version (from the extension manifest, or the version directory name) */
  extensions: Partial<Record<ExtensionKind, string>>;
}

/** Outcome of checking/connecting one extension bridge across discovered browser profiles. */
export interface ExtensionConnectResult {
  kind: ExtensionKind;
  connected: boolean;
  profiles: ExtensionProfile[];
  browsers: string[];
  message: string;
  next?: string;
}
export interface ExtensionDiscoveryOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
  /** Explicit roots (tests): overrides the OS list and API_ANYTHING_EXTENSION_ROOTS. */
  roots?: ExtensionRoot[];
}

const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch {
    return undefined;
  }
};

const record = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

/** The token after `--` in an option: reject values that could make Chrome read another switch. */
const safeSegment = (s: string): string => s.replace(/[\r\n\0]/g, "_");

function chromeUserDataDirs(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): ExtensionRoot[] {
  if (platform === "win32") {
    const local = env.LOCALAPPDATA?.trim() || join(home, "AppData", "Local");
    return [
      { name: "Google Chrome", root: join(local, "Google", "Chrome", "User Data") },
      { name: "Microsoft Edge", root: join(local, "Microsoft", "Edge", "User Data") },
      { name: "Brave", root: join(local, "BraveSoftware", "Brave-Browser", "User Data") },
      { name: "Chromium", root: join(local, "Chromium", "User Data") },
      { name: "Vivaldi", root: join(local, "Vivaldi", "User Data") },
    ];
  }
  if (platform === "darwin") {
    const support = join(home, "Library", "Application Support");
    return [
      { name: "Google Chrome", root: join(support, "Google", "Chrome") },
      { name: "Microsoft Edge", root: join(support, "Microsoft Edge") },
      { name: "Brave", root: join(support, "BraveSoftware", "Brave-Browser") },
      { name: "Chromium", root: join(support, "Chromium") },
      { name: "Vivaldi", root: join(support, "Vivaldi") },
      { name: "Arc", root: join(support, "Arc", "User Data") },
    ];
  }
  const config = env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  return [
    { name: "Google Chrome", root: join(config, "google-chrome") },
    { name: "Microsoft Edge", root: join(config, "microsoft-edge") },
    { name: "Brave", root: join(config, "BraveSoftware", "Brave-Browser") },
    { name: "Chromium", root: join(config, "chromium") },
    { name: "Vivaldi", root: join(config, "vivaldi") },
  ];
}

/** Existing Chromium user-data directories on this OS, or the injected list for tests. */
export function extensionBrowserRoots(opts: ExtensionDiscoveryOptions = {}): ExtensionRoot[] {
  if (opts.roots) return opts.roots;
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const home = opts.home ?? env.HOME?.trim() ?? homedir();
  const injected = env.API_ANYTHING_EXTENSION_ROOTS?.trim();
  if (injected) {
    try {
      const parsed = JSON.parse(injected) as unknown;
      if (Array.isArray(parsed))
        return parsed.flatMap((r) => {
          const o = record(r);
          return typeof o?.name === "string" && typeof o?.root === "string" ? [{ name: o.name, root: o.root }] : [];
        });
    } catch {
      /* malformed override: fall back to the OS list */
    }
  }
  return chromeUserDataDirs(platform, env, home).filter((r) => isDir(r.root));
}

function installedInProfile(profileDir: string): Partial<Record<ExtensionKind, string>> {
  const found: Partial<Record<ExtensionKind, string>> = {};
  const prefs = record(readJson(join(profileDir, "Preferences")));
  const settings = record(prefs?.extensions)?.settings;
  const prefSettings = record(settings);
  for (const kind of Object.keys(EXTENSION_IDS) as ExtensionKind[]) {
    const id = EXTENSION_IDS[kind];
    const dir = join(profileDir, "Extensions", id);
    let version: string | undefined;
    if (isDir(dir)) {
      try {
        for (const entry of readdirSync(dir)) {
          const manifestPath = join(dir, entry, "manifest.json");
          if (!existsSync(manifestPath)) continue;
          const manifest = record(readJson(manifestPath));
          version = typeof manifest?.version === "string" ? manifest.version : entry;
          break;
        }
      } catch {
        /* unreadable extension dir */
      }
    }
    if (!version && prefSettings) {
      const entry = record(prefSettings[id]);
      if (entry && entry.state !== 0 && !(Array.isArray(entry.disable_reasons) && entry.disable_reasons.length))
        version =
          typeof record(entry.manifest)?.version === "string"
            ? (record(entry.manifest)!.version as string)
            : "installed";
    }
    if (version) found[kind] = version;
  }
  return found;
}

/** Every profile of every discovered browser that has at least one supported extension installed. */
export function discoverExtensionProfiles(opts: ExtensionDiscoveryOptions = {}): ExtensionProfile[] {
  const out: ExtensionProfile[] = [];
  for (const root of extensionBrowserRoots(opts)) {
    if (!isDir(root.root)) continue;
    const localState = record(readJson(join(root.root, "Local State")));
    const infoCache = record(record(localState?.profile)?.info_cache) ?? {};
    const names = new Set<string>(Object.keys(infoCache));
    try {
      for (const entry of readdirSync(root.root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (entry.name === "Default" || /^Profile \d+$/.test(entry.name)) names.add(entry.name);
      }
    } catch {
      continue;
    }
    for (const profile of names) {
      if (profile === "Guest Profile" || profile === "System Profile") continue;
      const dir = join(root.root, profile);
      if (!isDir(dir)) continue;
      const extensions = installedInProfile(dir);
      if (!Object.keys(extensions).length) continue;
      const info = record(infoCache[profile]);
      const label =
        typeof info?.name === "string" && info.name.trim()
          ? info.name.trim()
          : typeof info?.gaia_name === "string" && info.gaia_name.trim()
            ? info.gaia_name.trim()
            : undefined;
      const email = typeof info?.user_name === "string" && /@/.test(info.user_name) ? info.user_name.trim() : undefined;
      out.push({
        browser: root.name,
        profile,
        ...(label ? { name: label } : {}),
        ...(email ? { email } : {}),
        userDataDir: root.root,
        dir,
        extensions,
      });
    }
  }
  return out;
}

export function profilesWithExtension(profiles: ExtensionProfile[], kind: ExtensionKind): ExtensionProfile[] {
  return profiles.filter((p) => !!p.extensions[kind]);
}

const WINDOWS_EXE: Record<string, { dir: string; bin: string }[]> = {
  "Google Chrome": [{ dir: "Google/Chrome/Application", bin: "chrome.exe" }],
  "Microsoft Edge": [{ dir: "Microsoft/Edge/Application", bin: "msedge.exe" }],
  Brave: [{ dir: "BraveSoftware/Brave-Browser/Application", bin: "brave.exe" }],
  Chromium: [{ dir: "Chromium/Application", bin: "chrome.exe" }],
  Vivaldi: [{ dir: "Vivaldi/Application", bin: "vivaldi.exe" }],
  Arc: [{ dir: "Arc/Application", bin: "Arc.exe" }],
};

const POSIX_EXE: Record<string, string[]> = {
  "Google Chrome": [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/opt/google/chrome/chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
  ],
  "Microsoft Edge": [
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/opt/microsoft/msedge/msedge",
    "/usr/bin/microsoft-edge",
  ],
  Brave: [
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/opt/brave.com/brave/brave",
    "/usr/bin/brave-browser",
  ],
  Chromium: [
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/snap/bin/chromium",
  ],
  Vivaldi: ["/Applications/Vivaldi.app/Contents/MacOS/Vivaldi", "/usr/bin/vivaldi"],
  Arc: ["/Applications/Arc.app/Contents/MacOS/Arc"],
};

/** The installed executable for a browser name from `discoverExtensionProfiles`, if found. */
export function browserExecutable(
  browser: string,
  opts: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; home?: string } = {},
): string | undefined {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  if (platform === "win32") {
    const roots = [env.LOCALAPPDATA?.trim(), env.PROGRAMFILES?.trim(), env["PROGRAMFILES(X86)"]?.trim()].filter(
      (r): r is string => !!r,
    );
    for (const { dir, bin } of WINDOWS_EXE[browser] ?? [])
      for (const root of roots) {
        const candidate = join(root, dir, bin);
        if (existsSync(candidate)) return candidate;
      }
    return undefined;
  }
  return (POSIX_EXE[browser] ?? []).find((p) => existsSync(p));
}
export type SpawnDetached = (binary: string, args: string[]) => void;

const defaultSpawn: SpawnDetached = (binary, args) => {
  const child = spawn(binary, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
};

/**
 * Open `url` in a discovered browser profile, returning the executable and arguments used. A
 * already-running browser receives the URL in that profile; a closed one starts on it.
 */
export function openProfileUrl(
  profile: ExtensionProfile,
  url: string,
  opts: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; home?: string; spawn?: SpawnDetached } = {},
): { binary: string; args: string[] } {
  const binary = browserExecutable(profile.browser, opts);
  if (!binary) throw new Error(`could not find the ${profile.browser} executable to open ${url} in ${profile.profile}`);
  const args = [
    `--user-data-dir=${safeSegment(profile.userDataDir)}`,
    `--profile-directory=${safeSegment(profile.profile)}`,
    url,
  ];
  (opts.spawn ?? defaultSpawn)(binary, args);
  return { binary, args };
}

/** The extension onboarding page that pairs a browser with an OpenCode Browse relay code. */
export function browsePairingUrl(code: string, port?: number): string {
  if (!/^[0-9A-Za-z-]{8,9}$/.test(code))
    throw new Error(`invalid OpenCode Browse pairing code: ${JSON.stringify(code)}`);
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535))
    throw new Error(`invalid OpenCode Browse relay port: ${JSON.stringify(port)}`);
  const hash = `code=${encodeURIComponent(code)}${port === undefined ? "" : `&port=${port}`}`;
  return `chrome-extension://${BROWSE_EXTENSION_ID}/onboarding.html#${hash}`;
}

/** The ChatGPT extension page whose load wakes its service worker and native-host reconnect. */
export const codexWakeUrl = (): string => `chrome-extension://${CODEX_EXTENSION_ID}/codex-work-sidepanel.html`;

/** The Claude in Chrome extension intercepts this URL and reconnects its native host. */
export const claudeReconnectUrl = (): string => CLAUDE_RECONNECT_URL;

/** Compact display label for messages: "Google Chrome / Profile 2". */
export const profileLabel = (p: Pick<ExtensionProfile, "browser" | "profile">): string => `${p.browser} / ${p.profile}`;

/**
 * Check immediately, then poll every `intervalMs` until `check` returns a truthy value or
 * `timeoutMs` (a safety cap) runs out. Checks and waits are state-based: the first check happens
 * before any timer is scheduled, so an already-ready condition returns with no delay.
 */
export async function waitFor<T>(
  check: () => T | undefined | null | false | Promise<T | undefined | null | false>,
  timeoutMs: number,
  intervalMs = 25,
): Promise<T | undefined> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  const gap = Math.max(1, intervalMs);
  for (;;) {
    const value = await check();
    if (value) return value;
    const left = deadline - Date.now();
    if (left <= 0) return undefined;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, Math.min(gap, left));
    });
  }
}

/** Chromium browser names this discovery/install layer knows how to reach. */
export const CHROMIUM_BROWSER_NAMES = [
  "Google Chrome",
  "Microsoft Edge",
  "Brave",
  "Chromium",
  "Vivaldi",
  "Arc",
] as const;

const NATIVE_HOST_BROWSER_DIRS: Record<string, { darwin: string; linux: string; windows: string }> = {
  "Google Chrome": {
    darwin: "Google/Chrome",
    linux: "google-chrome",
    windows: "Software\\Google\\Chrome",
  },
  "Microsoft Edge": {
    darwin: "Microsoft Edge",
    linux: "microsoft-edge",
    windows: "Software\\Microsoft\\Edge",
  },
  Brave: {
    darwin: "BraveSoftware/Brave-Browser",
    linux: "BraveSoftware/Brave-Browser",
    windows: "Software\\BraveSoftware\\Brave-Browser",
  },
  Chromium: {
    darwin: "Chromium",
    linux: "chromium",
    windows: "Software\\Chromium",
  },
  Vivaldi: {
    darwin: "Vivaldi",
    linux: "vivaldi",
    windows: "Software\\Vivaldi",
  },
  Arc: {
    darwin: "Arc/User Data",
    linux: "",
    windows: "Software\\Arc",
  },
};

/**
 * The NativeMessagingHosts directory one Chromium browser reads on macOS/Linux, or undefined for
 * a browser whose manifest registration is Windows-only/unknown. On Windows all browsers read
 * manifests from any path registered under their own HKCU registry key.
 */
export function nativeMessagingHostsDir(
  browser: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const dirs = NATIVE_HOST_BROWSER_DIRS[browser];
  if (!dirs) return undefined;
  const home = env.HOME?.trim() || homedir();
  if (platform === "darwin") return join(home, "Library", "Application Support", dirs.darwin, "NativeMessagingHosts");
  if (platform === "linux")
    return dirs.linux
      ? join(env.XDG_CONFIG_HOME?.trim() || join(home, ".config"), dirs.linux, "NativeMessagingHosts")
      : undefined;
  return undefined;
}

/** The HKCU key Windows Chromium browsers read native-messaging host registrations from. */
export function nativeMessagingRegistryKey(browser: string, hostName: string): string | undefined {
  const dirs = NATIVE_HOST_BROWSER_DIRS[browser];
  if (!dirs) return undefined;
  return `HKCU\\${dirs.windows}\\NativeMessagingHosts\\${hostName}`;
}
