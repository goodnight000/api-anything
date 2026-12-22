/**
 * Automatic discovery and connection of the three supported Chromium extensions (OpenCode Browse,
 * ChatGPT/Codex, Claude in Chrome). No real browser, CLI or network: roots/profiles, spawns, RPC
 * probes and CLI runners are all injected.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionProfile } from "../src/extensions.js";
import {
  BROWSE_EXTENSION_ID,
  browsePairingUrl,
  browserExecutable,
  CLAUDE_EXTENSION_ID,
  CLAUDE_RECONNECT_URL,
  CODEX_EXTENSION_ID,
  claudeReconnectUrl,
  codexWakeUrl,
  discoverExtensionProfiles,
  EXTENSION_IDS,
  extensionBrowserRoots,
  nativeMessagingHostsDir,
  nativeMessagingRegistryKey,
  openProfileUrl,
  profileLabel,
  profilesWithExtension,
  waitFor,
} from "../src/extensions.js";

const profile = (
  browser: string,
  name: string,
  extensions: ExtensionProfile["extensions"],
  extra: Partial<ExtensionProfile> = {},
): ExtensionProfile => ({
  browser,
  profile: name,
  userDataDir: join(tmpdir(), `${browser} User Data`),
  dir: join(tmpdir(), `${browser} User Data`, name),
  extensions,
  ...extra,
});

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "api-anything-ext-"));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const put = (file: string, text: string): void => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
};

test("discovery reads Local State, extension manifests and Preferences fallback without launching", async () => {
  await withTempDir(async (dir) => {
    const chrome = join(dir, "chrome");
    const edge = join(dir, "edge");
    put(
      join(chrome, "Local State"),
      JSON.stringify({
        profile: {
          info_cache: {
            Default: { name: "Work", user_name: "me@example.com" },
            "Profile 1": { name: "Play" },
            "Profile 2": {},
          },
        },
      }),
    );
    put(join(chrome, "Default", "Extensions", BROWSE_EXTENSION_ID, "1.2.3", "manifest.json"), '{"version":"1.2.3"}');
    put(
      join(chrome, "Default", "Preferences"),
      JSON.stringify({
        extensions: {
          settings: {
            [CODEX_EXTENSION_ID]: { state: 1, manifest: { version: "9.8.7" } },
            [CLAUDE_EXTENSION_ID]: { state: 0, manifest: { version: "0.1" } },
          },
        },
      }),
    );
    put(join(chrome, "Profile 1", "Extensions", CLAUDE_EXTENSION_ID, "2.3.4", "manifest.json"), '{"version":"2.3.4"}');
    mkdirSync(join(chrome, "Profile 2"), { recursive: true });

    put(
      join(edge, "Local State"),
      JSON.stringify({ profile: { info_cache: { "Profile 1": { gaia_name: "Edge Work" } } } }),
    );
    put(join(edge, "Default", "Extensions", CLAUDE_EXTENSION_ID, "3.0.0", "manifest.json"), '{"version":"3.0.0"}');

    const profiles = discoverExtensionProfiles({
      roots: [
        { name: "Google Chrome", root: chrome },
        { name: "Microsoft Edge", root: edge },
        { name: "Brave", root: join(dir, "missing") },
      ],
    });
    assert.deepEqual(profiles, [
      {
        browser: "Google Chrome",
        profile: "Default",
        name: "Work",
        email: "me@example.com",
        userDataDir: chrome,
        dir: join(chrome, "Default"),
        extensions: { browse: "1.2.3", codex: "9.8.7" },
      },
      {
        browser: "Google Chrome",
        profile: "Profile 1",
        name: "Play",
        userDataDir: chrome,
        dir: join(chrome, "Profile 1"),
        extensions: { claude: "2.3.4" },
      },
      {
        browser: "Microsoft Edge",
        profile: "Default",
        userDataDir: edge,
        dir: join(edge, "Default"),
        extensions: { claude: "3.0.0" },
      },
    ]);
    assert.deepEqual(EXTENSION_IDS, {
      browse: BROWSE_EXTENSION_ID,
      codex: CODEX_EXTENSION_ID,
      claude: CLAUDE_EXTENSION_ID,
    });
    assert.deepEqual(profilesWithExtension(profiles, "claude").map(profileLabel), [
      "Google Chrome / Profile 1",
      "Microsoft Edge / Default",
    ]);
    assert.deepEqual(profilesWithExtension(profiles, "codex").map(profileLabel), ["Google Chrome / Default"]);
    assert.deepEqual(profilesWithExtension(profiles, "browse").length, 1);

    const injected = extensionBrowserRoots({
      env: {
        API_ANYTHING_EXTENSION_ROOTS: JSON.stringify([{ name: "Chrome", root: chrome }, { bad: true }]),
      },
    });
    assert.deepEqual(injected, [{ name: "Chrome", root: chrome }]);
    assert.deepEqual(extensionBrowserRoots({ env: {}, platform: "win32", home: join(dir, "empty-home") }), []);
  });
});

test("browser executable lookup and openProfileUrl use the profile's own user-data dir", async () => {
  await withTempDir(async (dir) => {
    const local = join(dir, "Local");
    const exe = join(local, "Google", "Chrome", "Application", "chrome.exe");
    put(exe, "");
    const env = { LOCALAPPDATA: local };
    assert.equal(browserExecutable("Google Chrome", { env, platform: "win32" }), exe);
    assert.equal(browserExecutable("Microsoft Edge", { env, platform: "win32" }), undefined);
    const calls: { binary: string; args: string[] }[] = [];
    const spawn = (binary: string, args: string[]) => {
      calls.push({ binary, args });
    };
    const p = profile("Google Chrome", "Profile 2", { browse: "1.2.3" }, { userDataDir: join(dir, "profile data") });
    const opened = openProfileUrl(p, "https://example.com/x", { env, platform: "win32", spawn });
    assert.equal(opened.binary, exe);
    assert.deepEqual(opened.args, [
      `--user-data-dir=${join(dir, "profile data")}`,
      "--profile-directory=Profile 2",
      "https://example.com/x",
    ]);
    assert.deepEqual(calls, [opened]);
    assert.throws(
      () =>
        openProfileUrl(profile("Brave", "Default", { codex: "1" }), "https://example.com", {
          env,
          platform: "win32",
          spawn,
        }),
      /could not find the Brave executable/,
    );
  });
});

test("extension URLs validate pairing codes and relay ports", () => {
  assert.equal(
    browsePairingUrl("ABCD-EFGH", 19988),
    `chrome-extension://${BROWSE_EXTENSION_ID}/onboarding.html#code=ABCD-EFGH&port=19988`,
  );
  assert.equal(
    browsePairingUrl("ABCD-EFGH"),
    `chrome-extension://${BROWSE_EXTENSION_ID}/onboarding.html#code=ABCD-EFGH`,
  );
  assert.throws(() => browsePairingUrl("bad code", 19988), /invalid OpenCode Browse pairing code/);
  assert.throws(() => browsePairingUrl("ABCD-EFGH", 0), /invalid OpenCode Browse relay port/);
  assert.throws(() => browsePairingUrl("ABCD-EFGH", 65536), /invalid OpenCode Browse relay port/);
  assert.equal(codexWakeUrl(), `chrome-extension://${CODEX_EXTENSION_ID}/codex-work-sidepanel.html`);
  assert.equal(claudeReconnectUrl(), CLAUDE_RECONNECT_URL);
});

test("waitFor checks immediately and only waits on timeout or polling", async () => {
  let calls = 0;
  const now = await waitFor(() => {
    calls++;
    return "ready";
  }, 5000);
  assert.equal(now, "ready");
  assert.equal(calls, 1);

  let attempts = 0;
  const polled = await waitFor(
    () => {
      attempts++;
      return attempts >= 3 ? "third" : undefined;
    },
    1000,
    5,
  );
  assert.equal(polled, "third");
  assert.ok(attempts >= 3);

  const timedOut = await waitFor(() => false, 20, 5);
  assert.equal(timedOut, undefined);
});

test("native-messaging host paths and registry keys cover the known Chromium browsers", () => {
  assert.equal(
    nativeMessagingHostsDir("Google Chrome", "darwin", { HOME: "/Users/x" }),
    join("/Users/x", "Library", "Application Support", "Google", "Chrome", "NativeMessagingHosts"),
  );
  assert.equal(
    nativeMessagingHostsDir("Chromium", "linux", { HOME: "/home/x" }),
    join("/home/x", ".config", "chromium", "NativeMessagingHosts"),
  );
  assert.equal(nativeMessagingHostsDir("Google Chrome", "win32", {}), undefined);
  assert.equal(nativeMessagingHostsDir("Unknown", "darwin", {}), undefined);
  assert.equal(
    nativeMessagingRegistryKey("Google Chrome", "com.openai.codexextension"),
    "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.openai.codexextension",
  );
  assert.equal(
    nativeMessagingRegistryKey("Microsoft Edge", "com.anthropic.claude_code_browser_extension"),
    "HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.anthropic.claude_code_browser_extension",
  );
  assert.equal(nativeMessagingRegistryKey("Unknown", "x"), undefined);
});

test("connectBrowseExtension discovers profiles, runs browse pair, opens onboarding and waits for connection", async () => {
  const { connectBrowseExtension } = await import("../src/browse.js");
  const profiles = [
    profile("Google Chrome", "Default", { browse: "1.2.3" }),
    profile("Microsoft Edge", "Profile 1", { browse: "1.2.3" }),
    profile("Google Chrome", "Profile 2", { codex: "9.8.7" }),
  ];
  let opened = false;
  const opens: { profile: string; url: string }[] = [];
  const statuses: number[] = [];
  const pairs: { binary: string; waitSeconds: number; timeoutMs: number }[] = [];
  let killed = 0;
  const res = await connectBrowseExtension({
    profiles,
    timeoutMs: 2000,
    pollMs: 10,
    cli: async (_bin, args) => {
      if (args[0] === "status") {
        statuses.push(statuses.length);
        const status = opened
          ? { connected: true, pairingState: "connected", extension: { connected: true } }
          : { connected: false, pairingState: "pairing", relay: { endpoint: "http://127.0.0.1:19999" } };
        return { code: 0, stdout: JSON.stringify(status), stderr: "", timedOut: false };
      }
      throw new Error(`unexpected browse arguments: ${args.join(" ")}`);
    },
    pair: (binary, waitSeconds, timeoutMs, onCode) => {
      pairs.push({ binary, waitSeconds, timeoutMs });
      onCode("ABCD-EFGH");
      return {
        done: Promise.resolve({ code: 0, stdout: "Pairing code: ABCD-EFGH\n", stderr: "", timedOut: false }),
        kill: () => {
          killed++;
        },
      };
    },
    open: async (p, url) => {
      opens.push({ profile: profileLabel(p), url });
      opened = true;
    },
  });
  assert.equal(res.connected, true);
  assert.equal(res.kind, "browse");
  assert.equal(res.profiles.length, 2);
  assert.deepEqual(res.browsers, ["Google Chrome", "Microsoft Edge"]);
  assert.match(res.message, /OpenCode Browse bridge connected/);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0]!.binary, "browse");
  assert.equal(pairs[0]!.waitSeconds, 2);
  assert.equal(pairs[0]!.timeoutMs, 2000);
  assert.equal(killed, 1);
  assert.deepEqual(opens, [
    {
      profile: "Google Chrome / Default",
      url: `chrome-extension://${BROWSE_EXTENSION_ID}/onboarding.html#code=ABCD-EFGH&port=19999`,
    },
    {
      profile: "Microsoft Edge / Profile 1",
      url: `chrome-extension://${BROWSE_EXTENSION_ID}/onboarding.html#code=ABCD-EFGH&port=19999`,
    },
  ]);
  assert.ok(statuses.length >= 2);
});

test("connectBrowseExtension short-circuits when connected and reports absent extensions or a timeout", async () => {
  const { connectBrowseExtension } = await import("../src/browse.js");
  const connected = await connectBrowseExtension({
    profiles: [profile("Google Chrome", "Default", { browse: "1.2.3" })],
    timeoutMs: 500,
    cli: async () => ({
      code: 0,
      stdout: JSON.stringify({ connected: true, pairingState: "connected", extension: { connected: true } }),
      stderr: "",
      timedOut: false,
    }),
    pair: () => {
      throw new Error("pair must not run when already connected");
    },
  });
  assert.equal(connected.connected, true);

  let pairCalls = 0;
  const absent = await connectBrowseExtension({
    profiles: [profile("Google Chrome", "Profile 2", { codex: "9.8.7" })],
    timeoutMs: 200,
    cli: async () => ({
      code: 0,
      stdout: JSON.stringify({ connected: false, pairingState: "unpaired" }),
      stderr: "",
      timedOut: false,
    }),
    pair: () => {
      pairCalls++;
      throw new Error("pair must not run without an installed extension");
    },
  });
  assert.equal(absent.connected, false);
  assert.match(absent.message, /no Chromium browser profile has the OpenCode Browse extension installed/);
  assert.equal(pairCalls, 0);

  let killed = 0;
  const timedOut = await connectBrowseExtension({
    profiles: [profile("Google Chrome", "Default", { browse: "1.2.3" })],
    timeoutMs: 60,
    pollMs: 5,
    cli: async () => ({
      code: 0,
      stdout: JSON.stringify({ connected: false, pairingState: "pairing" }),
      stderr: "",
      timedOut: false,
    }),
    // Never produces a pairing code, so no browser page is opened.
    pair: () => ({
      done: new Promise(() => undefined),
      kill: () => {
        killed++;
      },
    }),
    open: () => {
      throw new Error("open must not run without a pairing code");
    },
  });
  assert.equal(timedOut.connected, false);
  assert.match(timedOut.message, /did not connect within 60 ms/);
  assert.equal(killed, 1);
});

test("connectCodexExtension installs the host for discovered browsers, opens the wake page and waits", async () => {
  const { connectCodexExtension } = await import("../src/codex-host.js");
  const profiles = [
    profile("Google Chrome", "Default", { codex: "9.8.7" }),
    profile("Microsoft Edge", "Default", { codex: "9.8.7", claude: "3.0.0" }),
    profile("Google Chrome", "Profile 1", { browse: "1.2.3" }),
  ];
  const installs: string[][] = [];
  const opens: { profile: string; url: string }[] = [];
  let awake = false;
  const res = await connectCodexExtension({
    profiles,
    timeoutMs: 1000,
    pollMs: 5,
    rpc: async () => {
      if (!awake) throw new Error("host not answering");
      return { ok: true };
    },
    installHost: async (browsers) => {
      installs.push(browsers);
    },
    open: async (p, url) => {
      opens.push({ profile: profileLabel(p), url });
      awake = true;
    },
  });
  assert.equal(res.connected, true);
  assert.equal(res.kind, "codex");
  assert.deepEqual(res.browsers, ["Google Chrome", "Microsoft Edge"]);
  assert.deepEqual(installs, [["Google Chrome", "Microsoft Edge"]]);
  assert.deepEqual(opens, [
    { profile: "Google Chrome / Default", url: codexWakeUrl() },
    { profile: "Microsoft Edge / Default", url: codexWakeUrl() },
  ]);
  assert.match(res.message, /ChatGPT extension bridge connected/);
});

test("connectCodexExtension short-circuits when answering and reports missing extension or timeout", async () => {
  const { connectCodexExtension } = await import("../src/codex-host.js");
  let installs = 0;
  const already = await connectCodexExtension({
    profiles: [profile("Google Chrome", "Default", { codex: "9.8.7" })],
    timeoutMs: 500,
    rpc: async () => ({ ok: true }),
    installHost: () => {
      installs++;
    },
    open: () => {
      throw new Error("wake page must not be opened when already connected");
    },
  });
  assert.equal(already.connected, true);
  assert.equal(installs, 0);

  const absent = await connectCodexExtension({
    profiles: [profile("Google Chrome", "Default", { browse: "1.2.3" })],
    timeoutMs: 200,
    rpc: async () => {
      throw new Error("host not answering");
    },
    installHost: () => {
      installs++;
    },
  });
  assert.equal(absent.connected, false);
  assert.match(absent.message, /no Chromium browser profile has the ChatGPT extension installed/);
  assert.equal(installs, 0);

  const timedOut = await connectCodexExtension({
    profiles: [profile("Google Chrome", "Default", { codex: "9.8.7" })],
    timeoutMs: 50,
    pollMs: 5,
    rpc: async () => {
      throw new Error("host not answering");
    },
    installHost: () => undefined,
    open: () => undefined,
  });
  assert.equal(timedOut.connected, false);
  assert.match(timedOut.message, /did not connect within 50 ms/);
  assert.match(timedOut.next ?? "", /api-anything codex install/);
});

test("connectClaudeExtension installs the host for discovered browsers, opens reconnect and waits", async () => {
  const { connectClaudeExtension } = await import("../src/claude-host.js");
  const profiles = [
    profile("Google Chrome", "Default", { claude: "3.0.0" }),
    profile("Google Chrome", "Profile 2", { browse: "1.2.3" }),
  ];
  const installs: string[][] = [];
  const opens: { profile: string; url: string }[] = [];
  const tools: string[] = [];
  let awake = false;
  const res = await connectClaudeExtension({
    profiles,
    timeoutMs: 1000,
    pollMs: 5,
    rpc: async (tool) => {
      tools.push(tool);
      if (!awake) throw new Error("host not answering");
      return { ok: true };
    },
    installHost: async (browsers) => {
      installs.push(browsers);
    },
    open: async (p, url) => {
      opens.push({ profile: profileLabel(p), url });
      awake = true;
    },
  });
  assert.equal(res.connected, true);
  assert.equal(res.kind, "claude");
  assert.deepEqual(res.browsers, ["Google Chrome"]);
  assert.deepEqual(installs, [["Google Chrome"]]);
  assert.deepEqual(opens, [{ profile: "Google Chrome / Default", url: claudeReconnectUrl() }]);
  assert.ok(tools.length >= 2);
  assert.ok(tools.every((t) => t === "tabs_context_mcp"));
  assert.match(res.message, /Claude extension bridge connected/);

  let noInstall = 0;
  const absent = await connectClaudeExtension({
    profiles: [profile("Google Chrome", "Default", { browse: "1.2.3" })],
    timeoutMs: 200,
    rpc: async () => {
      throw new Error("host not answering");
    },
    installHost: () => {
      noInstall++;
    },
  });
  assert.equal(absent.connected, false);
  assert.match(absent.message, /no Chromium browser profile has the Claude in Chrome extension installed/);
  assert.equal(noInstall, 0);

  const timedOut = await connectClaudeExtension({
    profiles: [profile("Google Chrome", "Default", { claude: "3.0.0" })],
    timeoutMs: 50,
    pollMs: 5,
    rpc: async () => {
      throw new Error("host not answering");
    },
    installHost: () => undefined,
    open: () => undefined,
  });
  assert.equal(timedOut.connected, false);
  assert.match(timedOut.message, /did not connect within 50 ms/);
  assert.match(timedOut.next ?? "", /api-anything claude install/);
});
