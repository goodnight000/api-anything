/** Library entry: `import { call } from "api-anything"`. */

import { createRequire } from "node:module";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ServerOptions } from "./mcp.js";

export { type BatchItem, type BatchOptions, type BatchResult, callReads } from "./batch.js";
export { browserAvailable, browserChoice, closeBrowser } from "./browser.js";
export { classify } from "./classify.js";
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
export type { Condition, Filter, Filtered, FilterOp, FilterValue } from "./filter.js";
export { type AddInput, addOperation, capturePage, healOperation } from "./heal.js";
export { learnOperation, rankCandidates } from "./learn.js";
export { prepareLink } from "./links.js";
export {
  createLongMemory,
  type LongMemoryOptions,
  type LongMemoryProvider,
} from "./longmemory.js";
export { pull, search } from "./registry.js";
export { shutdown } from "./report.js";
export {
  type FilterNote,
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
export { matchUrl, type UrlMatch } from "./url-match.js";

/**
 * The MCP server's module brings the MCP SDK and ajv, about 130 files that most importers never use, so
 * the first server loads it. `createServer` answers at once, not with a promise, hence a require of an ES
 * module (which Node allows from 22.12) rather than an import().
 */
const mcp = () => createRequire(import.meta.url)("./mcp.js") as typeof import("./mcp.js");

/** An MCP server with api-anything's tools, for a transport of your own. */
export function createServer(opts?: ServerOptions): McpServer {
  return mcp().createServer(opts);
}

/** Serve MCP over this process's stdin and stdout. */
export async function serveStdio(opts?: ServerOptions): Promise<void> {
  return mcp().serveStdio(opts);
}
