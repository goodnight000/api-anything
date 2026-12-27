# Instructions for coding agents

`docs/DESIGN.md` is the authoritative spec. Read it before changing behavior. `docs/research/`
holds the evidence behind it, including the api-anything bugs that must not come back.

## Layout

| file | job |
|---|---|
| `src/types.ts` | contract between the browser layer and the core; add optional fields only |
| `src/spec.ts` | zod schema of a site spec |
| `src/codec.ts` | read and write values through decoded request layers; untouched bytes stay identical |
| `src/learn.ts`, `src/match.ts` | exchanges + example args -> Operation, URL matching and parameter extraction |
| `src/paging.ts` | paging found in a capture (two pages of one list), and the stand-in for a short page value |
| `src/confirm.ts` | a write's recorded `confirm()` dialogs: the digest, and which ones a tier-3 run accepts |
| `src/secrets.ts` | what counts as a credential, the scan that finds one in a spec, and `redact` for messages |
| `src/outline.ts` | a compact summary of a captured response, for choosing a request and a recipe |
| `src/classify.ts` | response -> ok/drift/auth/rate/blocked/input/error; `judge` also extracts |
| `src/extract.ts` | parse, extract, pick, cap |
| `src/filter.ts` | a view's `where`, `sort` and `limit`: the items of an answer's list to return, what a cell compares as, and the CLI's `--where`; pure |
| `src/format.ts` | `--format` and `--out`: an answer's rows as csv, tsv, jsonl or json, the formula guard, and the file they go to |
| `src/stream.ts` | server-sent event streams: the bounds every read of one keeps to, and their decoding into a list of events |
| `src/sent.ts` | the documents and data requests a page sent, from its DevTools session: the ones Playwright never reports when another run turns routing on beside it |
| `src/deadline.ts` | the time limit on reading an answer and on testing a call's args: synchronous work stopped from outside (Node's `vm` timeout); Node only, so no module the registry Worker bundles imports it |
| `src/http.ts` | tier 1: fill the template, send with Node fetch |
| `src/browser.ts` | Chrome via playwright-core: trigger capture, tier 2 page fetch, login; or a context of its own in an attached browser; or, with `API_ANYTHING_CDP_SESSIONS=user`, tabs of its own in that browser's own context for the user's own specs |
| `src/attach.ts` | `API_ANYTHING_CDP`: the loopback DevTools endpoint of a browser the user runs, given or (`chrome`) read from Chrome's `DevToolsActivePort`, checked before anything connects; `API_ANYTHING_CDP_SESSIONS`: whose sessions the user's own specs use there, and what is refused in the user's context; `AttachError`; the machine-wide lock's path |
| `src/browse.ts` | `API_ANYTHING_BROWSE`: tier-2 fetches of the user's own reads through OpenCode Browse's CLI, in a tab named and closed here, the answer back in slices on stdout |
| `build.mjs` | `npm run build` after tsc: `dist/`'s JavaScript as a bundle, its licences, and stable names for what is loaded after the start (DESIGN.md "Startup and the build") |
| `src/undici.cts`, `src/html.cts` | the parts of undici a request uses, and the HTML parser, each loaded on first use; CommonJS so that Node, Bun, esbuild and wrangler can all follow the `require` |
| `src/proxy.ts` | `API_ANYTHING_PROXY`: site traffic through an outbound proxy, the same rules for tier 1 (`siteFetch`) and Chrome; catalog traffic never |
| `src/heal.ts` | add, rescan, recapture, tier-3 trigger runs, captures |
| `src/execute.ts` | `call()`: the tier ladder, classifier actions, heal guards, write rules |
| `src/trace.ts` | `trace`: the attempts of a call's log as its result shows them, redacted, addresses cut to origin and path |
| `src/wall.ts` | what a walled call is told, from what it may carry (`bareCall`, `wallStep`, `coolStep`): call, cool-down and status alike |
| `src/seal.ts` | AES-256-GCM sealing of session and capture files; the data key from the OS store or `API_ANYTHING_KEY`; the no-key fallback |
| `src/lock.ts` | the cross-process lock beside a file: an exclusive SQLite transaction the OS releases when its holder dies; `LockBusy`; `claim`, a hold across async work |
| `src/session.ts`, `src/store.ts` | `~/.api-anything`: cookie jar, specs, heal log, state, write ledger, call log, export |
| `src/status.ts` | `status`: each op's health from the local files only, each problem with its `next` |
| `src/checks.ts` | `verify`: run each read's example and checks, judge pass/fail/inconclusive, keep the record `publish` gates on |
| `src/vet.ts` | the shared rules a spec someone else wrote must pass: on pull, publish, load and in CI |
| `src/registry.ts` | the registry service's client (`docs/REGISTRY.md`, wire contract `src/registry-api.ts`): `pull`, `search`, the bundled upgrade |
| `src/publish.ts`, `src/share.ts` | what an upload sends and the scans before it (`publish` previews it); `shareOps` sends what the rules allow, signed, after the clean replay nothing on record proved; the heal-back |
| `src/review.ts` | why the registry holds a version for review: the fixed categories `/v1/stats` counts, and the words and `next` an uploader is shown; pure, the Worker bundles it |
| `src/report.ts`, `src/background.ts` | reports of calls of registry versions and the counts that ride with them (`countEvent`), in the background, and `shutdown` (a library caller's bounded wait for them); an idle MCP server's verification of candidates |
| `src/snapshots.ts`, `src/changes.ts`, `src/budget.ts` | a read's cache entry and watchers' baselines (keyed by args and session, never naming either); what changed between two answers; a site's request budget |
| `src/registry-api.ts` | the wire contract with the registry service: endpoints' types, request signing, version hashing |
| `src/search.ts`, `src/domain.ts` | pure pieces the registry service shares: an op's summary, the index entry, query scoring; host to site |
| `src/url-match.ts` | a page's address to the installed reads whose `trigger.url` it is, with their args; pure, and never a regex made from the address |
| `src/graph.ts`, `src/context.ts` | `find_context` and `context`: a graph of the installed specs (sites, ops, args, returned fields), ranked for a question within a text budget; `graph.ts` is pure, `context.ts` caches it in `graph.json` (docs/CONTEXT.md) |
| `src/identity.ts` | the install's Ed25519 key, signed request headers, and `settings.json` (whether to share) |
| `src/files.ts`, `src/savefile.ts`, `src/learnfile.ts` | reads that answer a file: which answers are one, its name and metadata (pure, the Worker bundles it); saving the bytes in the caller's directory; the captured request to learn one from |
| `src/schema.ts` | JSON Schemas of the answers: a call's result, an op's data, each MCP tool's `outputSchema`; permissive, since a mismatch breaks the call |
| `src/clientgen.ts` | `client`: generate a typed TypeScript module from a site's read contracts, delegating execution to `call()` |
| `src/clean.ts` | a call with no cookies or session values, over plain HTTP: whether an op is public |
| `src/learnsite.ts` | `learn_site`: add's two runs with the user's args, the pick from the outline, a holdout call, a clean replay, then share |
| `src/setup.ts` | `setup`: connect the MCP server and the skill to each agent, the key, the one question |
| `src/opencode.ts` | OpenCode's config files for `setup`: which one holds the entry, and edits that keep its comments |
| `src/skill.ts` | the skill folder's copies: install, the stamp, and refreshing an untouched older copy |
| `src/sessions.ts` | `sessions`: each stored sign-in, its source and its end, names only; the expired and expiring problems `status` adds |
| `src/login.ts`, `src/import.ts` | sign in by importing the everyday browser's cookies; re-import on `auth` |
| `src/cli.ts`, `src/cli-main.ts`, `src/cli-help.ts`, `src/mcp.ts`, `src/mcp-learn.ts`, `src/index.ts`, `src/host.ts`, `src/version.ts` | entry points (thin CLI dispatcher + lazy command implementation and help), package version; `mcp-learn.ts` is the MCP `learn_site` tool; `host.ts` is `api-anything/host`, call-only (docs/HOST.md) |
| `src/profile-state.ts`, `src/sqlite.ts`, `src/quiet.ts` | whether api-anything's own Chrome profile may hold a site's sign-in: a cookie name not known to be anonymous, offline; node:sqlite loaded without its warning; dropping one named warning of Node's or undici's |
| `src/serve.ts`, `src/openapi.ts` | `serve`: MCP over HTTP, REST endpoints that run the MCP tools' own handlers (`createToolset`), the token, Origin and Host guards; the OpenAPI 3.1 document (docs/SERVE.md) |
| `src/program.ts`, `src/program-worker.ts` | a program an agent writes: its limits, whose reads go when (`Turns`), and the thread with the separate JavaScript engine it runs in |
| `src/kept-programs.ts` | programs kept to run again by name, and the rows a `run --new` has not seen |
| `src/mcp-program.ts` | the MCP tool `run_program`: what a program may read, what the next one may reuse, and where `save` writes |
| `src/signature.ts`, `src/sample.ts` | an op in one line for a program's author; what its answer looks like, words cut out (`response.sample`) |
| `src/jobs.ts` | an MCP call still running at its deadline answers with a job; identical calls join it |
| `src/clients.ts` | `mcp --print-config`: how each MCP client adds the server, with absolute paths |
| `registry/` | the registry service: a Cloudflare Worker with D1 (docs/REGISTRY.md); `registry/src/replay.ts` replays a version held only for a skipped clean replay; `registry/review.ts` is the maintainer's review queue |
| `skills/api-anything/` | the agent skill: a short `SKILL.md` core, and `references/` for authoring and writes; it never restates a tool description or `--help` |

## Rules

- Keep modules small. Don't add speculative abstractions. Comment only a non-obvious why.
- Never put a credential in a spec: refs (`cookie:x`, `session:x`) only. Any change to learning
  must keep the "no credential in the serialized spec" tests passing.
- Writes: never perform one to learn or heal it (intercept and abort). Send it once per call and
  retry only on 400/401/403/404. Require `allowWrites` at every entry point.
- No site-specific code in `src/`. Add the pattern to `test/fixture/server.ts` instead.
- Healing is reactive: always send the stored template first.
- A spec in `sites/` must pass `vetShared` (`test/registry.test.ts` checks every one): pulled specs
  run with other people's sessions.
- Tests use `node:test` and never touch the network beyond localhost.

## Commands

```sh
npm run check                                  # tsc over src and test, no emit
npm run lint                                   # Biome: format and lint, no changes
npm run format                                 # Biome: apply formatting and safe fixes
npm test                                       # all tests
npm run build                                  # dist/: declarations with tsc, then the bundle (build.mjs)
node --import tsx --test test/<file>.test.ts   # one file
npm run cli -- <command>                       # run the CLI from source
```

Don't commit AI attribution trailers.
