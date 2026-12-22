# Browser extension bridges (2026-12-22)

What the browser extensions installed in the user's Chrome can expose to api-anything, checked
against the installed manifests/extension code and the upstream repositories. Question: can
api-anything's browser tiers run in the user's real, signed-in Chrome through one of these
extensions instead of a Playwright profile?

## Summary

| Extension | Installed | Source | Transport | Usable by a third-party local app? |
|---|---|---|---|---|
| [ChatGPT](https://chromewebstore.google.com/detail/hehggadaopoacecdllhhajmbjkdcmajg) (`hehggadaopoacecdllhhajmbjkdcmajg`, `Control your browser with ChatGPT`) | 1.26.1217.11231 | Closed (OpenAI) | `nativeMessaging` to host `com.openai.codexextension` (ChatGPT desktop / Codex), side panel | No |
| [Claude in Chrome](https://chromewebstore.google.com/detail/fcoeoabgfenejglbffodgkkbkcdhcgfn) (`fcoeoabgfenejglbffodgkkbkcdhcgfn`) | 1.0.121 | Closed (Anthropic) | `nativeMessaging` to `com.anthropic.claudecode` / `com.anthropic.claude_browser_extension`; driven by Claude Code (`claude --chrome`) | No |
| [OpenCode Browse](https://chromewebstore.google.com/detail/mfnicocicmmlkpjnaffgihfjhdgjkdjg) (`mfnicocicmmlkpjnaffgihfjhdgjkdjg`) | connected: 0.5.1, protocol v3 | [anomalyco/browse](https://github.com/anomalyco/browse), MIT; [product page](https://opencode.ai/product/browse) | Extension keeps a WebSocket to the loopback relay (`/extension`); per-tab `chrome.debugger`; CLI `browse` 0.5.1 with MCP stdio server (`browse mcp`) and CLI tools | Yes, over its CLI/MCP tools; **not** as a CDP endpoint |

Local state at last check: Chrome 159.0.8154.58; relay pid 14408 on `127.0.0.1:19988`, browser id
`chrome-this-computer-3` (`cdp-extension`); relay token at `~/.local/share/browse/relay-token`.
Neither `com.openai.*` nor `com.anthropic.*` is registered under Chrome's
`NativeMessagingHosts` key on this machine.

### ChatGPT

- Manifest permissions include `debugger`, `nativeMessaging`, `sidePanel`, `tabs`,
  `tabGroups`, `webNavigation`, `scripting`, `declarativeNetRequestWithHostAccess`, `<all_urls>`.
- Talks to ChatGPT desktop / Codex through the native messaging host `com.openai.codexextension`;
  its side panel embeds the Codex web UI.
- No public protocol or source. GitHub only has reverse-engineering and installer projects:
  [justwe-bot/dsh-browser](https://github.com/justwe-bot/dsh-browser) (report on extension <->
  `com.openai.codexextension` <-> local Codex app-server), `Nitrene123/codex-chatgpt-extension-installer`.
- Confirmed in a live run: Chrome launches any registered host for
  `com.openai.codexextension`, so api-anything can install its own host for the extension
  (`src/codex-host.ts`, `api-anything codex install`). The extension then accepts CDP-backed RPC
  methods over framed JSON-RPC (`getInfo`, `createTab`, `attach`, `executeCdp`, `finalizeTabs`,
  `turnEnded`, `bridge.drainEvents`) — see "Implemented bridge: `API_ANYTHING_CODEX`" below.
- It is still a closed, private protocol that changes without notice; the bridge is deliberately
  narrow (tier-2 own reads only, no capture, writes, login window or healing).

### Claude in Chrome

- Manifest permissions include `nativeMessaging`, `debugger`, `sidePanel`, `tabs`, `tabGroups`,
  `scripting`, `<all_urls>`. `externally_connectable` only lists `https://claude.ai/*`.
- Claude Code's `--chrome` flag enables the integration; the CLI exposes `mcp__claude-in-chrome__*`
  tools that the extension executes in the browser.
- Closed source. Relevant public material is issues in
  [anthropics/claude-code](https://github.com/anthropics/claude-code) (native host setup) and
  community wrappers such as `stolot0mt0m/claude-chromium-native-messaging` (register the host for
  other Chromium browsers) and `chxsong/Claude-in-Arc`.
- Not usable by api-anything; the clean composition is to let Claude Code use its own browser
  tools in the same session where api-anything is an MCP server.

### OpenCode Browse

- Architecture: extension (Chromium, paired with a token) holds a WebSocket to the relay
  (`127.0.0.1:19988`, `/extension`); the relay drives each tab through `chrome.debugger`. The
  relay starts on demand and is already paired here.
- Interfaces: `browse <tool>` CLI, `browse execute`, and `browse mcp` (stdio MCP server). Tools
  include `navigate`, `snapshot`, `click`, `fill`, `type`, `press`, `select`, `hover`, `drag`,
  `scroll`, `eval`, `wait_for`, `dialog`, `upload`, `emulate`, `webmcp`, `screenshot`,
  `screenshot_diff`, `network`, `console`, `recording`, `execute`, `tabs`, `handoff`,
  `demonstrate`, `settings`, `status`.
- `execute` runs Playwright-style JavaScript in a sandbox on the relay (no Node/fs/fetch; page work
  goes through `page.evaluate`), returning JSON.
- `network` capture records requests/responses but redacts credentials (cookie values, auth and
  API-key headers, secret-named fields) and never fetches HTML/CSS/image bodies. That is the
  opposite of what api-anything's `capture`/`add`/`learn_site` and healing need, which record exact
  exchanges and enforce their own write guards.
- There is **no CDP endpoint** on the current Rust relay (0.5.1). It answers `410 Gone` to the
  earlier TypeScript relay's routes (`/json/version`, `/json/list`, `/v1/*`, `/cli/*`,
  `/network/*`, `/recording/*`, `/devtools/*`, see `rust/crates/browse-relay/src/serve.rs`,
  `legacy_route`). `chromium.connectOverCDP` against it therefore fails.
- Repository: <https://github.com/anomalyco/browse> (MIT; product page
  <https://opencode.ai/product/browse>). Note the repository does not take pull requests.

## Implemented bridge: `API_ANYTHING_BROWSE` (2026-12-22)

`src/browse.ts` is an opt-in bridge for what the relay does expose: tier-2 `pageFetch` through the
`browse` CLI (`API_ANYTHING_BROWSE`; `API_ANYTHING_BROWSE_BIN` overrides the binary). It refuses
everything the tool-level interface cannot guard: shared/catalog specs, MCP-learned ops, writes,
trigger runs, captures, `learn_site`, profile cookie reads, login windows and healing; it is
mutually exclusive with `API_ANYTHING_CDP`. Design and limits are in `docs/DESIGN.md` ("OpenCode
Browse bridge") and `docs/REFERENCE.md`.

Runtime facts verified against the installed relay/extension while testing:

- `browse execute --code <script>` (also `--timeoutMs <int>`, `--tab <id>`) must be spawned without
  a shell; `--file` is not supported. `files.dir` is the host temp directory (`os.tmpdir()`) and
  request/response bodies can travel through `files.write`/`files.read` (returning a body over
  ~2 MB from the script fails); `page.close()` inside `execute` fails, so the host closes the
  relay-owned tab with `browse tabs close --tab <id>`.
- `fetch(url, { redirect: "manual" })` returns an opaque redirect (`status: 0`); `network.start()`
  captures the 3xx exchange with `response.status` and `location`, plus an internal second exchange
  for the target with `failure: "net::ERR_ABORTED"`. Server-side hit logs confirmed the target was
  not requested. Request `Cookie` is `[redacted]` in the capture; response headers are not.
- Capture shape: `cap.exchanges[]` with `request {method,url,headers:[{name,value}],resourceType}`
  and `response {status,headers:[{name,value}]}` (or `failure`), `request.redirectedFrom` for
  internal hops.
- A live localhost own read through `call()` returned the page's JSON at tier 2, and the redirect
  hop was followed only when the caller's redirect policy allowed it.

Not done: ChatGPT and Claude extensions have no public control surface a third-party app can use
(see above); no direct JSON-RPC/MCP client to Browse was added; no write, capture, trigger or
login-window support exists in the bridge.

## Compatibility with api-anything

api-anything's browser tiers (`src/browser.ts`) own a Playwright persistent context, or attach to a
running Chromium over CDP. Tier 2 and tier 3, write guards, redirect policy, dialogs, streaming and
"nothing was sent" reasoning rely on per-page CDP `Fetch` interception and route guards (DESIGN.md
"Attached browser"; maintainer explained the coupling in [issue #156](https://github.com/goodnight000/api-anything/issues/156) and invited a focused feature
request for a narrow provider interface). A tool-level browser bridge cannot preserve those
guarantees as-is:

- No raw network capture (Browse redacts credentials) and no intercept-and-abort of writes.
- No manual per-hop redirect control from page `fetch()` (`redirect: "manual"` yields an
  opaque redirect), which api-anything's tier 2 uses to decide each hop against its policy.
- No CDP URL to hand to `API_ANYTHING_CDP`.

What works today, with no code changes:

- **`API_ANYTHING_CDP=chrome` + `API_ANYTHING_CDP_SESSIONS=user`** attaches api-anything's browser
  tiers to the user's running Chrome 144+ (this machine has 159), including its default profile and
  sign-ins. Enable "Allow remote debugging for this browser instance" at
  `chrome://inspect/#remote-debugging`; Chrome asks to allow each new connection and shows its
  automation banner. The installed extensions stay loaded and are unaffected. In `user` mode the
  user's own specs and the bundled ones run in that browser's context; catalog specs, `learn_site`
  and agent-learned ops keep a separate context; runs that need write guards are refused there
  with a `next` (DESIGN.md). `API_ANYTHING_BROWSER` and the profile lock are not used while
  attached.
- **Windows cookie import**: `src/import.ts` does not support Chromium app-bound encryption on
  Windows (`login` falls back to `login --window`). `API_ANYTHING_CDP=chrome` with
  `API_ANYTHING_CDP_SESSIONS=user` is therefore the way to use the signed-in Chrome on Windows.
- **Agents**: `browse` is an MCP server, and api-anything is an MCP server; an agent that has both
  (OpenCode already does; `browse install -a claude -a codex` adds browse to the other two) can
  use Browse tools for real-browser page work/handoff and api-anything for site operations.

## Recommendation

1. Use `API_ANYTHING_CDP=chrome` + `API_ANYTHING_CDP_SESSIONS=user` to control the real Chrome
   with api-anything; that is the supported, guarded path and needs no extension bridge.
2. When remote debugging is unavailable, `API_ANYTHING_BROWSE` (OpenCode Browse already paired)
   or `API_ANYTHING_CODEX=1` after `api-anything codex install` (ChatGPT extension installed)
   covers tier-2 reads of the user's own specs in that Chrome (read-only; no capture, writes,
   login window or healing). Otherwise use the browser's own extension/agent for page work and
   handoff; do not drive the Claude extension from api-anything.
3. A broader extension backend (tier 3, capture, write guards) would need a provider interface
   inside api-anything (the maintainer asked for a focused feature request in #156) and a relay
   with raw capture and request interception; the current Browse relay has neither, so the bridge
   stays deliberately narrow.

## Repositories checked

Extension listings:
- [ChatGPT — Chrome Web Store](https://chromewebstore.google.com/detail/hehggadaopoacecdllhhajmbjkdcmajg) (`hehggadaopoacecdllhhajmbjkdcmajg`)
- [Claude — Chrome Web Store](https://chromewebstore.google.com/detail/fcoeoabgfenejglbffodgkkbkcdhcgfn) (`fcoeoabgfenejglbffodgkkbkcdhcgfn`)
- [OpenCode Browse — Chrome Web Store](https://chromewebstore.google.com/detail/mfnicocicmmlkpjnaffgihfjhdgjkdjg) (`mfnicocicmmlkpjnaffgihfjhdgjkdjg`)

Sources and reports:
- <https://github.com/anomalyco/browse> (OpenCode Browse: official source, MIT; product page <https://opencode.ai/product/browse>)
- <https://github.com/justwe-bot/dsh-browser> (ChatGPT extension <-> Codex native messaging write-up)
- <https://github.com/Nitrene123/codex-chatgpt-extension-installer> (loads the ChatGPT extension for Codex)
- <https://github.com/anthropics/claude-code/issues> (Claude in Chrome native host issues #55524, #31971)
- <https://github.com/stolot0mt0m/claude-chromium-native-messaging> (Claude extension