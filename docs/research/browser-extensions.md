# Browser extension bridges (2026-12-22)

What the browser extensions installed in the user's Chrome can expose to api-anything, checked
against the installed manifests/extension code and the upstream repositories. Question: can
api-anything's browser tiers run in the user's real, signed-in Chrome through one of these
extensions instead of a Playwright profile?

## Summary

| Extension | Installed | Source | Transport | Usable by a third-party local app? |
|---|---|---|---|---|
| [ChatGPT](https://chromewebstore.google.com/detail/hehggadaopoacecdllhhajmbjkdcmajg) (`hehggadaopoacecdllhhajmbjkdcmajg`, `Control your browser with ChatGPT`) | 1.26.1217.11231 | Closed (OpenAI) | `nativeMessaging` to host `com.openai.codexextension` (ChatGPT desktop / Codex), side panel | Yes, through its private native-messaging protocol: full RPC/CDP driver (`CodexDriver`); the public `API_ANYTHING_CODEX` bridge stays tier-2 reads only |
| [Claude in Chrome](https://chromewebstore.google.com/detail/fcoeoabgfenejglbffodgkkbkcdhcgfn) (`fcoeoabgfenejglbffodgkkbkcdhcgfn`) | 1.0.121 | Closed (Anthropic) | `nativeMessaging` to `com.anthropic.claude_code_browser_extension`; driven by Claude Code (`claude --chrome`) | Yes, through its native-messaging `execute_tool` protocol: `ClaudeDriver` exposes tabs, navigation, reading, JavaScript, screenshots, mouse/keyboard, forms, console/network and batches |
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
- **Live control confirmed:** Chrome launches any registered host for
  `com.openai.codexextension`, so api-anything installs its own host (`src/codex-host.ts`,
  `api-anything codex install`). The extension connects back and accepts framed JSON-RPC over native
  messaging; the host re-exposes the calls on a loopback HTTP endpoint (`codexRpc`). Against Chrome
  159 and extension 1.26.1217.11231 the following methods were observed in `background.js` and/or
  exercised live:
  - **Status/meta:** `ping` -> `"pong"`; `getInfo` -> `{type:"extension", family, name, version,
    metadata:{extensionId, extensionInstanceId}, cdpTimingVersion:2, cursorTimingVersion:1,
    blobDownloadsSupported, ...}`; `getBrowserPreviewAvailability`, `browserPreviewIssued`.
  - **Tabs and user data:** `getTabs` (`includeWindowIds?`), `getUserTabs` (`query?`, `limit?`,
    `includeFavicons?`), `getUserHistory`, `getTabContext`, `executeTabRead`, `getBookmarks`,
    `createNotification`, `getRecentlyClosedSessions`, `getTopSites`, `claimUserTab`, `createTab`
    (`preferredWindowId?`, `bootstrapTargetId?` -> `{id}`), `focusTab` (activates the tab and
    focuses its window -> `true`/`false`), `getCommittedTabUrl`, `nameSession`.
  - **Session/turn control:** `attach` (requires `networkPolicy:{constraints:[]}`), `attachTarget`,
    `detach`, `detachTarget`, `markTab` (`tabId`, `status:"handoff"|"deliverable"`), `finalizeTabs`
    (requires `keep: [{tabId,status}]`; `[]` closes agent tabs), `turnEnded` (ends the turn and
    publishes tabs hidden), `executeUnhandledCommand`.
  - **Debugger:** `executeCdp` is a generic passthrough with
    `{session_id,turn_id,target:{tabId},method,commandParams}`; only `Target.exposeDevToolsProtocol`
    and non-flattened `Target.setAutoAttach` are refused. Navigation detaches the debugger, so
    re-attach before the next CDP call. `executeCdpWithTiming` is limited to `T0`:
    `Page.getFrameTree`, `DOMSnapshot.captureSnapshot`, `Accessibility.getFullAXTree`,
    `Page.captureScreenshot`, `Page.getLayoutMetrics`, `Page.startScreencast`,
    `Page.stopScreencast`, `Page.screencastFrameAck`, `Page.createIsolatedWorld`,
    `DOM.getNodeForLocation`, `DOM.resolveNode`, `DOM.describeNode`, `Runtime.evaluate`,
    `Runtime.callFunctionOn`, `Input.dispatchMouseEvent`, `Input.dispatchKeyEvent`,
    `Input.insertText`, `Input.synthesizeScrollGesture`.
  - **Cursor:** `moveMouse` (`{session_id,turn_id,tabId,x,y,waitForArrival?}`; integer `tabId`,
    finite `x`/`y`) and `moveMouseWithTiming` set the overlay to `visible:true` with a move
    sequence, and when the tab is observed await the content script's `AGENT_CURSOR_ARRIVED` ack
    (`arrival:"acknowledged"`, `"skipped"` or `"unavailable"` otherwise). `notifyCursorArrived` is
    the content-script side.
  - **Cloud/download extras:** `supportsBlobDownloads`, `setBlobDownloadOrigin`; cloud/SIWC methods
    (`createCloudBrowserWindowTab`, `getCloudBrowserTabClaims`, `markCloudTabForHandoff`, SIWC grant
    calls) are local-Chrome stubs. `bridge.drainEvents` is an api-anything host-side loopback method
    that drains buffered `onCDPEvent` notifications (used for redirects), not an extension RPC.
- **Visible cursor overlay:** the content script injects `#codex-agent-overlay-root` with a closed
  shadow root and renders `AGENT_CURSOR_STATE`; it is visible only while the tab is observed (active
  tab in the focused window) and the turn is running. There is no standalone hide RPC: `moveMouse`
  shows it lazily (creating/focusing a tab does not), it stays while operations run, and ending the
  turn (`finalizeTabs` + `turnEnded` -> `isRunning=false`, publish hidden) hides it. Call
  `focusTab`, then `moveMouse`, then real input via `executeCdp` (`Input.dispatchMouseEvent` /
  `Input.dispatchKeyEvent`; typing works with `rawKeyDown` + `char` + `keyUp`).
- **Smart waiting and cursor UX:** check page state/conditions (readiness, selector presence and
  visibility, URL, `document.activeElement`, DOM text) and return as soon as they are true; timeouts
  are safety caps, never sleeps before the first check. `moveMouse` already awaits its arrival ack.
  Show the cursor only while actively working (first `moveMouse`), keep it up during operations, and
  hide it after ~500 ms idle by ending the turn. That delayed turn end is the hide mechanism.
- It is still a closed, private protocol that changes without notice. The public
  `API_ANYTHING_CODEX` bridge is deliberately narrow (tier-2 own reads only, no capture, writes,
  login window or healing); direct `CodexDriver` use below is full, unguarded browser control.

### Claude in Chrome

- Manifest permissions include `nativeMessaging`, `debugger`, `sidePanel`, `tabs`, `tabGroups`,
  `scripting`, `<all_urls>`. `externally_connectable` only lists `https://claude.ai/*`.
- Claude Code's `--chrome` flag enables the integration; the CLI exposes `mcp__claude-in-chrome__*`
  tools that the extension executes in the browser.
- Closed source. Relevant public material is issues in
  [anthropics/claude-code](https://github.com/anthropics/claude-code) (native host setup) and
  community wrappers such as `stolot0mt0m/claude-chromium-native-messaging` (register the host for
  other Chromium browsers) and `chxsong/Claude-in-Arc`.
- Usable by api-anything through the same native-messaging frame protocol (see "Implemented bridge:
  Claude in Chrome" below). The extension's API-key mode still gates sites: category checks are
  bypassed only when no real Anthropic key is configured (or a valid key is present), and per-domain
  permission prompts are satisfied by persisted `permissionStorage` grants in the extension profile.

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

## Implemented bridge: `API_ANYTHING_CODEX` (2026-12-22)

`src/codex.ts` is the opt-in tier-2 read bridge for the ChatGPT extension (`API_ANYTHING_CODEX`;
CLI setup via `api-anything codex install|remove`; host in `src/codex-host.ts`). It shares the same
`browseMode` contract, refusals, wall/login hints and tier-2 `pageFetch` path as OpenCode Browse,
and only runs the user's own read operations. `codexRpc(method, params, timeoutMs)` is the raw
loopback client for `<home>/codex-host.json` and reports setup hints as `AttachError` when the host
is down.

`src/codex-driver.ts` (`CodexDriver`, exported from `src/index.ts`) is the full interactive driver
on top of that RPC for agent scripts that need the extension's real browser:

```ts
import { CodexDriver } from "api-anything";

const driver = new CodexDriver(); // stable sessionId ("aa-api-anything"), random turnId, idleHideMs 500
await driver.open("https://advanti.com/en"); // reuse a held handoff tab, or create/focus one, wait for load/URL
await driver.waitForSelector("#storefront-search"); // immediate check; returns when visible
await driver.clickSelector("#storefront-search");
await driver.waitFor(`document.activeElement === document.querySelector("#storefront-search")`);
await driver.press("p");
await driver.press("c"); // real key events
await driver.press("Enter");
const firstProduct = await driver.waitForSelector('a[href*="/product/"]');
const url = await driver.evaluate<string>("location.href");
const shot = await driver.cdp("Page.captureScreenshot", { format: "png" });
const tabs = await driver.request("getTabs", driver.context); // every extension RPC
await driver.whenIdle(); // 500 ms after last op: finalizeTabs + turnEnded hides cursor and closes tab
```

- **Full access:** `request(method, params)` reaches every extension RPC listed above;
  `cdp(method, commandParams)` calls any CDP method through `executeCdp` (the debugger stays attached
  across `Page.navigate`, and `cdp` still re-attaches once if a call reports a detached target);
  helpers cover `open`, `focus`, `attach`, `evaluate`, `waitFor`, `waitForSelector`, `navigate`,
  `screenshot`, `moveMouse`, `click`, `clickSelector`, `press`, `typeText`, `typeInto`, `scroll`
  and `hide`.
- **State-based waits, no fixed sleeps:** `waitFor`/`waitForSelector` check immediately and return
  the first truthy result or first visible matching element (non-zero box, not `visibility:hidden`,
  `checkVisibility()` true); a visible tab polls in-page inside one awaited `Runtime.evaluate` and
  resolves as soon as the condition is truthy, while a hidden tab returns at once and the driver
  retries (5 ms spacing is only a polling floor, `timeoutMs` a safety cap). `waitForSelector` skips
  hidden duplicate elements (ADVANTI's first product link is a 0x0 "View this build" link), and
  `typeInto` targets the visible active match (not the first hidden DOM match). `navigate` waits
  for DOM-ready by default (`waitUntil: "interactive"`, or `"complete"` for subresources) and uses
  a per-navigation document marker so same-URL reloads cannot resolve against the old document;
  hash-only navigations resolve against the current document. No fixed sleeps run before a check.
  a busy counter prevents hiding mid-operation; 500 ms (`idleHideMs`, configurable) after the last
  operation the driver ends the turn with `finalizeTabs {keep: []}` + `turnEnded`, which hides the
  overlay and closes the tab. Pass `onIdle: "handoff" | "deliverable"` (or `hide({keep})`) to keep
  the tab, or call `hide()` to end immediately. The default `sessionId` is stable
  (`"aa-api-anything"`): `open()` checks `getTabs` first and reuses a tab the session holds
  (including a kept handoff tab) instead of creating duplicates; pass `{ reuse: false }` to force a
  new tab. A tab opened without any mouse move has no idle timer and is not closed until `hide()`.
- **Live verification (2026-12-22):** opened ADVANTI, found `#storefront-search` ~3 ms after
  navigation, clicked it with the visible cursor, typed real `p`, `c`, `Enter`, returned as soon as
  a visible product link appeared (page `readyState` still `interactive`), then hid the cursor ~0.55 s
  after the last operation (500 ms idle + cleanup RPCs) and left 0 session tabs. Earlier live runs
  measured `moveMouse` arrival ~190 ms and `moveMouseErrors: 0`. A later localhost fixture run verified
  `scroll`: wheel dispatch returned before the compositor applied it, and `waitFor` saw `scrollY`
  move 0→300 (+300) and 300→180 (−120); `typeInto`, `clickSelector`, screenshot and navigation
  also passed. Wait for `scrollY` before checking scroll-dependent state.
- **Limits:** full driver control is unguarded (no write interception, capture guards or dialogs); the
  private protocol can change; the overlay is only visible on an active/focused tab; no standalone
  hide RPC; cloud/SIWC methods are stubs on local Chrome.

## Implemented bridge: Claude in Chrome (2026-12-22)

`src/claude-host.ts` registers `api-anything claude-host` as the native-messaging host
`com.anthropic.claude_code_browser_extension` for extension `fcoeoabgfenejglbffodgkkbkcdhcgfn`
(`api-anything claude install|remove`; Windows writes a generated `claude-host.cmd` plus the HKCU
registry value; macOS/Linux write Chrome's `NativeMessagingHosts` manifest). Chrome launches the
host through the launcher; the host translates 4-byte little-endian length-prefixed JSON frames
(`type:"ping"` -> `pong`/`status_response`/`mcp_connected`; `type:"tool_request"` with
`method:"execute_tool"` and `params:{tool,args,tool_use_id,supports_tool_result_error_code:true}`;
matching `tool_response`) to a loopback `POST /rpc` endpoint authenticated with a per-run token in
`<home>/claude-host.json`. After install, open <https://clau.de/chrome/reconnect> once in Chrome.
`mcp_disconnected` or a closed stdio pipe fails every pending loopback call at once with
`the Claude extension disconnected` (a later `ping` marks the host connected again); the loopback
client appends the fetch cause (e.g. `ECONNREFUSED`) when the host cannot be reached.

`claudeRpc(tool, args, timeoutMs)` is the raw loopback client. `src/claude-driver.ts`
(`ClaudeDriver`, exported from `src/index.ts`) wraps the extension's tool surface:

```ts
import { ClaudeDriver } from "api-anything";

const driver = new ClaudeDriver();
await driver.open("https://example.com/"); // create tab in the MCP group + state-based load wait
await driver.evaluate("document.title");
await driver.waitForSelector('a[href*="iana.org"]'); // immediate check, returns when visible
await driver.clickSelector('a[href*="iana.org"]');
await driver.waitFor('location.href.includes("iana.org") && document.readyState === "complete"');
const text = await driver.pageText();
const tree = await driver.readPage({ filter: "interactive" });
const shot = await driver.screenshot(); // base64 JPEG
await driver.typeInto("#search", "mango");
await driver.close(); // close active tab in the MCP group
```

- **Full tool surface:** `request(tool, args)` / `call(tool, args)` reach every extension tool
  (`tabs_context_mcp`, `tabs_create_mcp`, `tabs_close_mcp`, `navigate`, `read_page`,
  `get_page_text`, `find`, `read_console_messages`, `read_network_requests`, `resize_window`,
  `browser_batch`, `form_input`, `computer`, `javascript_tool`). Helpers cover `tabs`,
  `open`, `useTab`, `close`, `evaluate`, `waitFor`, `waitForSelector`, `navigate`,
  `screenshot`/`screenshotResult`, `moveMouse`, `click`, `clickSelector`, `clickRef`,
  `scrollTo`, `typeText`, `press`, `typeInto`, `scroll`, `drag`, `zoom`, `fill`,
  `readPage`, `find`, `pageText`, `readConsole`, `readNetwork`, `resize` and `batch`.
- **Fresh tab/group cleanup:** `open` reads the MCP context before creating anything; when no group
  exists it reuses the blank tab created by `tabs_context_mcp(createIfEmpty: true)` instead of
  adding a second tab via `tabs_create_mcp`. Closing that tab returns "Group is now empty
  (auto-removed)", leaving no stray `chrome://newtab` tab in the browser. `navigate` skips the
  pre-navigation DOM marker on a fresh blank tab because `chrome://` pages refuse JavaScript
  (the extension logs debugger/runtime errors for script calls on them); the `navigate` tool
  resolves after load and `waitFor` then checks `readyState`/URL. This removes the extra tab and
  failed `chrome://` script call that previously amplified extension tab/debugger errors during
  repeated open/close runs.
- **State-based waits:** `waitFor`/`waitForSelector` check immediately and return the first truthy
  value or visible element; 25 ms retry spacing is only a polling floor and `timeoutMs` a safety cap.
  `navigate` waits for `document.readyState === "complete"` and a new document/URL marker; `typeInto`
  clears via a DOM selection and waits for focus. No fixed sleep precedes a check.
- **Synchronous evaluation:** `javascript_tool` does not await promises (a Promise serializes to
  `{}`), so `evaluate` wraps synchronous expressions in a JSON envelope. Query async state with
  `waitFor` polling instead of returning a Promise.
- **Cursor:** `computer` actions use the extension's own cursor drawing and hide it when the tool
  call finishes; there is no separate external overlay process.
- **Live verification (2026-12-22):** installed the host via `api-anything claude install`, stopped
  the temporary development host, opened `https://clau.de/chrome/reconnect` in existing Chrome
  Profile 2, and drove the extension through `ClaudeDriver`: opened `https://example.com/`, read
  title/text/accessibility tree, took a screenshot, clicked the IANA link with a real mouse event and
  waited for the new URL, read console/network, typed into an injected field (clearing the old value
  correctly), clicked a button, scrolled, ran a `browser_batch` with JavaScript + screenshot, resized
  the window, and closed the tab. `find` failed with `401 invalid x-api-key` because the extension
  had a dummy local key; use `readPage`/`evaluate` when no Anthropic key is configured. After
  the tab/group cleanup change, a fresh-group live run (read `tabs`, `open` reusing the created
  blank tab, state reads, waits, text/tree, screenshot, injected DOM field clear + type, click,
  `readPage` ref fill, scroll, drag, double-click, zoom, console/network, `browser_batch`,
  same-group navigate, `close`) passed; `close` returned "Group is now empty (auto-removed)"
  and the next `tabs_context_mcp` reported no groups.
- **Limits:** no raw CDP endpoint (tool-level control only), no write interception/capture guards, the
  extension's private frame protocol may change with updates, and site permissions/category gates live
  in the extension profile (wildcard `permissionStorage` grants were required in this profile). A tool
  call on an un-granted origin opens the extension's 600x600 MCP permission window; on a profile that
  is not signed in, that window shows the Claude for Chrome login/paywall screen. Live-test only on
  already-granted origins; otherwise use mocked RPC tests.

Not done: no direct JSON-RPC/MCP client to Browse was added; no write, capture, trigger or
login-window support exists in either tier-2 bridge.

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
   login window or healing). For interactive browser work in that same Chrome, scripts can use the
   full ChatGPT-extension driver (`CodexDriver` in `src/codex-driver.ts`). With Claude in Chrome
   configured instead, `api-anything claude install` plus `ClaudeDriver` (`src/claude-driver.ts`)
   gives the same interactive browser control through the extension's tool surface. Otherwise use the
   browser's own extension/agent for page work and handoff.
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