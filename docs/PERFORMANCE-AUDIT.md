# Performance passes

The first pass, against `4a785e8`, is in git history; [bench/README.md](../bench/README.md#november-22-rerun)
has a later run of its workloads. These ideas were measured or considered in it and rejected:

- Dropping the bodies of unmatched responses during a capture. A matched response plus unrelated hanging
  traffic took about 6.05 seconds under a 6-second budget, but those bodies hold the bootstrap evidence used
  to identify credentials.
- Native JSON parsing, because it rounds large integer IDs.
- Persistent response, session or spec caches, because they can hide changes.

## Second pass, 2026-11-19

Baseline `a6f6403`, candidate `628b22c` (the measured tree; this report and the raw results were added
after it). Five read-only reviewers (GPT-6.2 Astra) each covered one area: the call's hot
path, the browser tiers, success rate, agent experience, and startup and the registry. Every finding
was checked against the source, and the timing claims were measured, before anything changed.
Several were refuted that way: for example, result-store occupancy (0 versus 20 kept answers measured
86.8 versus 86.9 ms), the CLI import graph (about 15 ms left to save) and duplicate spec loading
(0.1 to 0.4 ms).

All numbers below are from Instabox `ci-runner` (Linux, 4 vCPU, Node 22.23.3), baseline and candidate
alternated for three rounds; each cell is the median of the three round medians. Raw output:
[bench/results/optimize-2026-11-19](../bench/results/optimize-2026-11-19).

### Engine (`bench/engine.mjs`)

That machine has a Secret Service whose keyring has no default collection, as headless Linux boxes
often do. `secret-tool store` fails there every time, and the failure was an uncached `SealError`, so
every cut answer paid for the subprocesses and was then **not kept**. It is now `KeyUnavailable`,
cached per process like a missing store: a home that has sealed still fails closed.

| Workload, keyring as found | Before, ms | After, ms | Change |
|---|---:|---:|---:|
| Localhost call, 1,000 records, cut | 58.94 | 19.30 | -67.3% |
| ...full answer kept for `get_result` | no (0/3) | yes (3/3) | fixed |
| Small localhost call | 1.96 | 1.97 | none |
| Cold CLI, first call on a fresh home | 165.5 | 183.3 | noise: ranges 154-181 / 165-185 |

With `API_ANYTHING_KEY` set (sealing works on both), no workload changed beyond noise: the 1,000-record
call measured 31.49 against 31.12 ms. The before figure on the keyring machine ranged 56 to 86 ms
across rounds (an earlier full run measured 76.05 against 20.70 ms). The engine-only workloads (judge, pick, cap, outline, build) did
not change. The old `cli-cold-localhost` workload runs every process on one home, so each waits for the
site's pacing slot the one before took: its 0.85 to 1.1 s is pacing, not startup. The new
`cli-cold-first-call` gives each process a fresh home; a cold call is about 180 ms, of which `--version`
alone is about 120 ms.

### Failure paths (`bench/paths.mjs`)

| Scenario | Before | After |
|---|---|---|
| Bare 403, then 429 on the example args | `drift` at tier 2 after 4.9 s, 8 site requests, Chrome launched | `rate` at tier 1 in 12 ms, 2 requests, `retryAfterMs` 120000 |
| `learn_site` on a page with a bot challenge | 36.0 s, 2 browser runs | 18.0 s, 1 run, same `login` next step |
| An arg spells `/login` in the path, site answers 200 JSON | `auth` (wrong) | `ok` |
| GraphQL `UNAUTHENTICATED` with prose "Access denied" | `error` (no recovery tried) | `auth` |
| A derived lookup rotates the session cookie | `auth`: the op's request sent the dead cookie | `ok` |
| `call_batch`, five reads, one field wanted | 3,355 characters of data (view ignored) | 60 characters |

Times are medians of three trials; the batch's time (about 4 s) is the site's pacing between
same-site reads, unchanged.

### Also changed, not separately timed

- A trigger run's page timeout is the run's remaining budget, not a fresh full one after the wait for
  the profile; Enter ends a `login --window` wait even while a subresource holds the page's load event.
- `learn_site` reuses a shared op only for the same port and hash route.
- Auth recovery sees a session value inside a slot template.
- A plain success no longer re-reads the session jar for redaction.
- A same-site `call_batch` holds no more server permits than it can use; `find_sites` names a next op
  only from the reads it shows.
- A search waits at most 8 s on the catalog, and the request is sent before the local specs are read.
- Skill refresh reads and hashes the packaged skill once, and only when a copy exists.
- Percent-encoding decides each character once per splice, not once per use.
- The registry Worker ranks versions before parsing their operations, and has an index on
  `sites(domain)` (migration 0011, applied on the next deploy).

### Known limitation

A path-scoped cookie ref resolves against the example's path, not the filled one.

## Third pass, 2026-12-23

The first two passes timed the engine inside Node. This one measured what the whole machine pays: CPU time of the
process tree, Chrome included, since the complaint was a laptop that heats up. Baseline `79e4eef`. Linux, 32
threads, Node 25.1, on a machine busy with other work, so CPU time is compared and wall time is not. Raw output:
[bench/results/browser-2026-12-23](../bench/results/browser-2026-12-23).

### Chrome (`bench/browser.mjs`)

Three rounds, both revisions at the same time, calls 5 s apart. "After" is `9ac0bd5`, before the last review fixes.

| Scenario | Before, CPU-s | After, CPU-s |
|---|---:|---:|
| One in-page call | 1.53 | 1.57 |
| Five in-page calls | 3.88 | 1.97 |
| Five full page runs | 3.97 | 2.21 |
| One in-page call, then 20 s idle | 1.82 | 1.84 |

So each further in-page call costs 0.10 CPU-seconds instead of 0.59, and each further page run 0.16 instead of
0.61. The first call costs what it did: starting Chrome is about one CPU-second, and nothing here avoids it.

### Repeated work

| What repeated | Before | After |
|---|---:|---:|
| Call with no login on record, repeated: Chrome starts, CPU | 1, 1.2-1.3 s | 0, 0.40 s |
| Call whose heal ends at a sign-in page, repeated | 1 start, about 4.5 s | 0 starts, about 0.1 s |
| Keeping a cut answer of 49 / 196 / 692 KB, store full | 17 / 72 / 230 ms | 0.8 / 2.2 / 5.5 ms |
| Registry requests of 5 idle servers, verification on, sped-up clock | 127 | 1 |
| Server from a `setup` entry, a second after start: processes, resident memory | 3, 276 MB | 1, 108 MB |
| The same on macOS 26.2, 6 s after start, both on 0.8.0 | 2, 207 MB | 1, 111 MB |

The second pass had measured store occupancy at 86.8 against 86.9 ms and left it: that was wall time of a whole
call. CPU time of the store alone showed a 25 to 42 times difference.

### Measured and dropped

- **Blocking images, media and fonts** in capture runs: no saving on three news and shop pages, whose rendering
  adds 0.1 to 0.4 CPU-seconds to Chrome's start.
- **Trimmed Chrome flags**: about a tenth of a start, within the noise.
- **zod schemas built at import** (#312): 12 ms of about 300. The cost is Node loading 418 files.
- **Idle timers, fsyncs, locks, the call log**: a whole idle server uses about 1.5 ms of CPU a minute.

### Left for later

- Tier 2 could fetch from a blank page on the site's origin and load the real one only for a wall. That saves the
  page's load and risks what the load sets for a protected site.
- Nothing about Chrome was measured on macOS.

## Fourth pass, 2026-12-23: startup

96% of real calls are plain HTTP and never open Chrome, so this pass measured what a process pays before
and around one request (#312). Baseline `2ce70132` (0.9.0). Both versions packed with `npm pack` and
installed as a user gets them, median CPU time of the whole process (`wait4`) over 21 alternating runs,
Linux, 32 threads. The machine was loaded (load average about 70), which raises every figure: `node -e 0`
alone took 22 to 24 ms, against 15 when idle. Compare the columns, not the milliseconds. Raw output:
[bench/results/startup-2026-12-23.txt](../bench/results/startup-2026-12-23.txt).

| CPU, ms | Node | 0.9.0 | Source changes only | And bundled |
|---|---|---:|---:|---:|
| `call`, localhost, plain JSON | 22 | 320 | 263 | 160 |
| | 24 | 297 | 234 | 177 |
| | 25 | 319 | 251 | 159 |
| `mcp`, start and stop | 22 | 256 | 253 | 122 |
| | 24 | 240 | 222 | 134 |
| | 25 | 282 | 268 | 125 |
| `import "api-anything"` | 22 | 307 | 168 | 100 |
| | 24 | 309 | 183 | 122 |
| | 25 | 337 | 181 | 112 |

An idle server's resident memory 5 s after its start fell from 91, 99 and 99 MB to 75, 82 and 80 (Node 22,
24, 25). Files loaded: 261 to 40 for a call, 314 to 46 for the server, 309 to 30 for an import.

### Where a call's CPU went

On 0.9.0 with Node 25, two fifths of it was on V8's background threads: about 40 ms collecting garbage in
parallel and about 60 compiling hot functions, WebAssembly under 1. Both follow from how much code is
loaded, and fell from 99 to 22 ms with it. On the main thread, in the order found:

- `import "undici"`: 111 files for one fetch. A request needs 44 of them.
- Node resolving, reading and linking the other 150 files, 95 of them zod's.
- zod building the spec's schemas (about 9 ms), then writing and compiling a parser per object schema to
  read one spec (9.1 ms, 4.4 without that).
- The HTML parser's tables, evaluated for calls that read JSON (5 to 9 ms).
- What the call itself does is small: SQLite locks about 1.3 ms, the call log 1.5, the spec's credential
  scan 1.4, the exit path under 1.

The server also ran ajv for a feature few clients use (about 8 ms), and a library import loaded the whole
MCP SDK. DESIGN.md, "Startup and the build", says what each became.

### Did not improve

- `--version`: about 30 ms before and after, of which Node is 22.
- An `API_ANYTHING_KEY` passphrase adds about 85 ms to each CLI call that opens a sealed file: that is
  scrypt, slow on purpose. With an OS key store the same call starts one subprocess instead.
- A call that reports to the registry pays for a second HTTP client, Node's own: 7 and 25 ms in two runs.
- 10x is out of reach for a Node process: Node itself and one request over the smallest HTTP client that
  sends the same bytes are more than a tenth of what 0.9.0 took.

### Measured and dropped

- **Node's built-in `fetch`** for site requests: cheaper, but each Node version carries another undici, so
  what a site sees would depend on the user's Node.
- **The whole CLI in one file**: a call 141 ms against 135, the server 134 against 116.
- **`require` instead of `import` for Node's modules** in the bundle: 4 to 15% more, though
  `import "node:http"` alone costs 20 ms more than requiring it (it loads Node's own undici).
- **V8 flags** (one GC thread, no optimizing compiler, a larger young generation): the work moves to the main
  thread; no total is lower.

### Checked

- The bytes on the wire: 44 cases (headers and their order, cookies, POST, forms, redirects, gzip in one and
  two members, br, deflate, zstd in three frames, cut bodies, resets, a proxy with credentials, CONNECT,
  connections reused at 1.5 and 6.5 s) gave the same requests and the same answers as 0.9.0 on Node 22, 24
  and 25. This caught one regression no test covered: undici's `index.js` also gives dispatchers the
  `connect` that a proxy tunnel needs. `test/proxy-tunnel.test.ts` holds it now.
- The bundled server started 720 times on Node 22, 24 and 25, up to 8 at once, 120 of them with an empty
  compile cache; each listed its tools, made a call and exited 0. A server had once failed to start in an
  earlier bundling prototype. That did not recur, in that prototype either (200 starts). One way to get it:
  hash-named files replaced while a server starts or runs. The build now deletes old files last and keeps the names of what
  loads late.
