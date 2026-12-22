/** Library entry: `import { call } from "api-anything"`. */

export { type BatchItem, type BatchOptions, type BatchResult, callReads } from "./batch.js";
export { connectBrowseExtension } from "./browse.js";
export { browserAvailable, browserChoice, closeBrowser } from "./browser.js";
export { classify } from "./classify.js";
export {
  type ClaudeContentBlock,
  ClaudeDriver,
  type ClaudeDriverOptions,
  type ClaudeDriverRpc,
  type ClaudeElementRect,
  type ClaudeImage,
  type ClaudeScreenshot,
  type ClaudeTab,
  type ClaudeTabContext,
  type ClaudeToolResult,
  type ClaudeWaitOptions,
  parseClaudeToolResult,
} from "./claude-driver.js";
export { claudeRpc, connectClaudeExtension, installClaudeHost, removeClaudeHost } from "./claude-host.js";
export {
  CodexDriver,
  type CodexDriverOptions,
  type CodexDriverRpc,
  type CodexElementRect,
  type CodexNavigateOptions,
  type CodexOpenOptions,
  type CodexTabStatus,
  type CodexWaitOptions,
} from "./codex-driver.js";
export { codexRpc, connectCodexExtension, installCodexHost, removeCodexHost } from "./codex-host.js";
export { describeOperation, type OperationDescription } from "./describe.js";
export {
  type CallOptions,
  type CallResult,
  call,
  heal,
  type NextAction,
  type NextCall,
  type Retry,
  type Tier,
  type WriteStatus,
} from "./execute.js";
export {
  BROWSE_EXTENSION_ID,
  browsePairingUrl,
  browserExecutable,
  CHROMIUM_BROWSER_NAMES,
  CLAUDE_EXTENSION_ID,
  CLAUDE_RECONNECT_URL,
  CODEX_EXTENSION_ID,
  claudeReconnectUrl,
  codexWakeUrl,
  discoverExtensionProfiles,
  EXTENSION_IDS,
  type ExtensionConnectResult,
  type ExtensionDiscoveryOptions,
  type ExtensionKind,
  type ExtensionProfile,
  type ExtensionRoot,
  extensionBrowserRoots,
  nativeMessagingHostsDir,
  nativeMessagingRegistryKey,
  openProfileUrl,
  profileLabel,
  profilesWithExtension,
  type SpawnDetached,
  waitFor,
} from "./extensions.js";
export { type AddInput, addOperation, capturePage, healOperation } from "./heal.js";
export { learnOperation, rankCandidates } from "./learn.js";
export { prepareLink } from "./links.js";
export { createServer, serveStdio } from "./mcp.js";
export { pull, search } from "./registry.js";
export { shutdown } from "./report.js";
export {
  type GetResultOptions,
  getResult,
  type ResultCursor,
  type ResultSlice,
  type ResultView,
  type Truncation,
} from "./results.js";
export {
  type Match,
  type Operation,
  type OperationLink,
  type Param,
  parseSite,
  type Request,
  type ResponseSpec,
  type Site,
  type Slot,
  type Trigger,
} from "./spec.js";
export { exportSite, listSites, loadSite, saveSite } from "./store.js";
export type { CaptureResult, Exchange, StoredCookie, TriggerStep } from "./types.js";
