# Changelog

Every release is on [npm](https://www.npmjs.com/package/api-anything). The checks made before releases 0.2.0 to
0.5.0 are in [RELEASE-READINESS.md at 0.10.1](https://github.com/goodnight000/api-anything/blob/v0.10.1/docs/RELEASE-READINESS.md).

## Unreleased

### Added

- `setup` connects OpenCode: `api-anything setup --agents opencode`. It adds the server to OpenCode's own config file, keeping its comments and other servers, and installs the skill. `mcp --print-config` prints the entry too.
- **Read sites you are signed in to through OpenCode Browse**, for a Chrome where a DevTools endpoint cannot be turned on. With `API_ANYTHING_BROWSE=1`, your own read operations that need a browser run in a background tab of the Chrome you paired with Browse. Writes, catalog operations and ones an agent learned are refused there. Off by default ([how it works](docs/REFERENCE.md#through-opencode-browse-api_anything_browse)).
- `login <site> --window --accept-confirms` signs in to a site that asks something with a browser `confirm()` first. The window declines a `confirm()` and still does by default, but now says so, in the terminal and in the answer. With the flag, which needs a person at a terminal, it accepts the site's own and says what it accepted; another site's page or frame is still declined.

### Changed

- **Paste a page's address and get its answer.** `call <url>` stopped and listed the choices when several operations read the page, which is so on 110 of the 200 sites. It now calls the likeliest one (a GitHub repository, not its languages; the jobs, not their count) and gives the commands of the others in `resolved.also`. `resolve <url>`, `find_sites` and `find_context` list the likeliest first.
- An address copied from the browser works with the page's title in it: `goodreads.com/book/show/35959740-circe`, `store.steampowered.com/app/504230/Celeste/`, `stackoverflow.com/questions/11227809/why-is-...`.

### Fixed

- The Python client's OpenAI Agents tools answer arguments that are not a JSON object with `ok: false`, `class: input` and the parse error. They raised, which ended the whole agent run.
- The module `python -m api_anything gen` writes declares a result key such as `__typename` under its own name. Its `TypedDict` class listed it as `_GetData__typename`, which Python's name mangling makes of it.
- **Learning on a slow machine or site no longer saves the page in place of its data request.** When that request took more than about 3 s to answer, `add` ended without it and saved the page, and every call then answered `ok` with no data. It now waits for the answer, up to the run's 30 s, and for the request the page sends because of it. If none is read it saves nothing and says which request went unanswered.
- `add` also waits for a data request that the page sends just as the run ends, as a busy machine can. It was seen but not waited for, so nothing was saved.
- `add --pick` learns from the request that has the picked fields, as `--extract` already did, not from the best-ranked one whatever it holds.
- `add` refuses `--extract` or `--pick` on a page or text, which they cannot read, instead of saving an operation that always answers `ok` with no data.
- A browser call or a repair waits for the operation's own request when it takes more than about 3 s to answer.
- `add` and `capture` no longer miss the page, or a request it sends, when another run that watches its page's requests starts beside them, as when an agent makes several calls at once.
- A call made from inside a browser page no longer fails when the site answers with a redirect while requests in that page are being watched: for a call that sends no cookies, a site whose front page leads to another address, a browser behind `API_ANYTHING_PROXY`, or a call beside a learning run. It ended with "its answer was not seen, so where it leads is unknown", and a redirected write was reported as one that may have run (#406).

## 0.12.0, 2026-12-25

Agents do much more with each step. Restart your agent after updating, so that it sees the new tools. As before, the sites that came with an older version change only with the update.

### Added

- **A call can return only the items you need.** `view.where` keeps the items of a list that hold every condition, `sort` orders them and `limit` takes the first (or last) n, so an agent no longer reads 3,000 jobs to find 100. It works in `call_operation`, `call_batch` and `get_result`, in the library, over REST, and as `--where 'title~engineer' --where 'price<500' --sort -price --limit 20` in the CLI, exports included. Prices such as "$1,299.00" compare as numbers, ISO dates as dates. The answer says how many items matched out of how many were read, and whether that was one page of a longer list.
- **A whole job in one short program.** An agent with a browser writes one script and reads only its result; an agent with API Anything called tool after tool and read everything. The new MCP tool `run_program` lets it write a program that reads any operation, loops, joins and filters, and returns only what matters, or saves it as a spreadsheet file. Programs run in a separate JavaScript engine that cannot reach your files, network or environment, and they only read.
- **Keep a job and run it again without an agent.** `run_program` with `keep` names a program; `api-anything run <name>` runs it again in seconds, for nothing, with other input if you like, to JSON or a spreadsheet file. `--new` gives only what earlier runs did not have, so a weekly job search shows this week's jobs. `api-anything programs` lists them.
- `list_operations` takes several `sites` and answers one line per operation, with what an answer looks like: a third to a fifth of the text. 832 operations have a recorded sample, with every word and name cut out.
- **One read for many values.** An item of `call_batch` takes `each: {param: [value, ...]}`: the agent writes the read once and gets one list back, with the values that failed named beside it, up to 100 calls.
- A pick path can use a key the item itself holds: `time[$dist-tags.latest]`.
- When a filter names several fields for one condition and no item has one of them, the others are searched and `filtered.noSuchField` names it; the whole answer was refused.
- npm's `getPackage` says when the current version was published and whether it is deprecated, and Greenhouse's `listAllJobs` gives each job's offices and departments, so neither question needs a second round of calls.

### Changed

- **Batches are many times faster.** Up to six reads of a site run side by side, and the first 20 go without a wait (it was one at a time, and five), when you are not signed in to it and it sets no limit of its own. The rate over a longer time is what it was, about one a second, and sites that publish a stricter limit keep it (Crossref and crates.io: one request at a time). On one busy machine, thirty npm packages took 55 s and now take 2 to 17 s, and nineteen trials took 18 s and now take 0.5 to 3 s.
- Large JSON answers are read several times faster: numbers are only checked one by one when one is too long for JavaScript.
- The MCP server's own tool descriptions are less than half as long, which every session pays for.
- `list_operations` no longer lists fields a second time to say their type is unknown.
- `find_sites` now points to `list_operations {sites}`, whose answer is text. `list_operations {site}` still answers JSON.
- The wait between two requests to a site is never shorter than its interval. It could be 30% shorter.

### Fixed

- `call` with a Google Maps search address works again, the README's first example among them. 0.11.0 answered that two reads have the page.

And six edge cases, all by @ildirimzadeh (#430, thanks):

- Learning an operation again keeps which of its params are optional, and which keys its lookups leave out.
- An upload that leaves out an optional text field sends its file in the right place.
- "Too many requests" on an error page is seen when the page's markup splits the words.
- An empty search page that also shows a sign-in form reads as no results, not as signed out.
- A missing page that embeds a captcha no longer pauses the whole site.

## 0.11.0, 2026-12-24

Update to get the deeper versions of sites you already have. An install keeps its own copy of the sites it came with, so Google Maps' reviews and hours, and the repaired Greenhouse and ClinicalTrials.gov, arrive only with this release.

### Added

- **78 more sites, and 35 deeper ones: 200 sites and 1,009 operations, from 122 and 374.** Each new site covers a job, not one read: search with filters, open one, and what you decide on. Among them:
  - Shopping and marketplaces: Best Buy, Newegg, Samsung, Dell, Flipkart, Myntra, eBay sellers, OLX.
  - Homes and cars: Redfin, Idealista, AutoScout24, AutoTrader.ca, Copart; Rightmove now searches and shows sold prices.
  - Jobs and companies: Indeed, Wellfound, Y Combinator, Trustpilot; Greenhouse, Lever, Ashby and Workday now cover whole boards.
  - Money: Stock Analysis, NSE India, Screener.in, FRED, U.S. Treasury, Kalshi, Polymarket, Binance; statements and screeners on Yahoo Finance and Nasdaq.
  - Research and government: PubMed, Crossref, OpenAlex, FDA, SAM.gov, USAspending, GovInfo, World Bank.
  - Developers and AI: OSV, NVD, Stack Overflow, Kaggle, OpenRouter, Artificial Analysis, RubyGems, Packagist, NuGet, Maven.
  - Travel: Agoda, Rome2Rio, Resy, FlightAware, Recreation.gov, Trainline; Google Maps now has reviews, hours, directions and more than 20 results.
  - Games, sport and media: SofaScore, 365Scores, Chess.com, MyAnimeList, Twitch, Fandom, Telegram, Threads, SoundCloud, Apple Podcasts, Poly Haven.

- A call returns `total`, how many the site counts in the whole list, for a spec that names it with `paging.total` (#419).
- A spec can leave a query or form key out of the request when its param is not given: `"omit": true` on the slot (#419).
- A README that shows what it does, in seven moving pictures (#418).

### Changed

- `booking.searchHotels` returns `rating` and `reviews` as numbers, not text.

### Fixed

- **A long-running server could stop reading web pages until it was restarted**, when a time limit ended while the HTML parser was loading for the first time (#419).
- A busy computer no longer refuses valid calls with "it took over 500 ms and was stopped" (#419).
- A page that no longer exists is not taken for a rate limit, which paused the whole site for 3 minutes (#419).
- Steps such as a click on "Show more" wait for the page's first requests, so learning no longer misses a list's paging on a slow machine (#414, thanks @BalderSKY).
- A cursor read out of a next-page address is decoded, so page 2 is found (#415, thanks @abhiishek-sharma).
- `add --har` reads a HAR that also holds a WebSocket (#416, thanks @abhiishek-sharma).
- Cookies imported from Firefox 142 and later keep their real expiry (#417, thanks @abhiishek-sharma).
- `clinicaltrials` answers again: the site refused the requests it used. It now has status, phase and place filters.
- `greenhouse.listJobs` finds the jobs of companies whose board leads to their own careers page (Stripe, Databricks, Airbnb).

## 0.10.1, 2026-12-23

Update if you read posts from X: `x.getTweet` in earlier versions stopped working on December 23.

### Fixed

- A learning run could fail with "Target page, context or browser has been closed" because another run's page closed as it started, and then every later run failed the same way until the browser closed. Such a run now takes a new browser, after the other runs in the old one have ended (#412).
- `x.getTweet` works again. X took the data out of its public pages on December 23. It now also returns likes, reposts, replies, quotes, bookmarks, views and every image, and a long post's whole text. Its fields are new: `author_url`, `url` and `card` are gone, `published_at` is now `created_at_ms`, and `image` is now `media`.
- `aldi.applianceDetails` and `workday.getJob` have examples that still exist.

### Added

- `x.listUserPosts`: the newest posts of a public X account, up to 5, with their counts. It needs no account and no browser.

### Removed

- `x.getProfile`, whose page no longer holds the profile. `x.getUser` returns the same facts and the follower counts.

## 0.10.0, 2026-12-23

If you teach api-anything new sites, update: this release fixes two ways a write could really be sent while it was being learned.

### Fixed

- **Learning two things at the same moment could really send one of the writes.** The second run's page was not guarded, so a write being learned, or a click in a read's steps that deletes something, reached the site. One run at a time was always guarded. Present in every version checked (0.8.0 and 0.9.0) (#404).
- A write that a page sends as it closes could slip out on a busy machine, about once in 300 pages in a traced run. The page is now watched for 0.3 s longer before it is closed (#410).
- The first call after a laptop slept, or after the process was very busy, could fail with "the connection was reset". A read is now asked once more on a new connection. A write never is (#409).
- On a busy machine, learning could miss a short streamed answer and learn the page around it instead (#405).
- A learning run no longer fails, and no longer makes later ones fail, because another run's page closed at that moment (#404).
- `setup` on Windows works where Claude Code, Codex, Gemini CLI or VS Code is started by a `.cmd` file: it writes the agent's config file instead of starting it. It also updates its own entry when that says `npx.CMD` (#316, #407).
- `google-flights.priceCalendar` asks for the caller's dates again, and for any month, not only the next two (#165, #402).
- Kept answers stay within their size limit when a key is added later, and importing the same cookies again no longer ends the pause after a failed sign-in (#399, #402).

### Changed

- **Several reads of one site answer sooner.** Up to five plain-HTTP reads in a row go at once when you are not signed in to the site. Five reads of arXiv took 0.2 to 0.35 s instead of 3.7. The rate over time is still about one a second, and signed-in calls, writes and sites with a pace of their own are spaced as before (#402).
- **A CLI call and a server start use about half the CPU**, and an idle server 16 to 19 MB less memory. `import "api-anything"` takes about a third of the CPU and loads the MCP SDK only when `createServer` or `serveStdio` is first called (#312, #408).
- The package ships bundled JavaScript, not minified, with the licences of what it holds in `dist/LICENSES.txt`. The public exports are the same. Internal files such as `dist/proxy.js` are gone, and `createServer()` is no longer an `instanceof` the `McpServer` class of your own copy of the MCP SDK (#408).
- Learning, repairing, and calls that run a page take 0.3 s longer (#410).
- The README shows what the tool does that `curl` cannot, with answers from today.

## 0.9.0, 2026-12-23

This is the first release on npm since 0.8.0. It includes everything listed under 0.8.1, which was never published.

### Added

- Call a pasted link. `api-anything call <url>` finds the installed read whose page it is and takes the arguments from the address; `resolve <url>` only shows it. Over MCP, `find_context` and `find_sites` answer a page's address with `candidates`. When several reads share a page, all are listed. Writes are never offered, and the address stays on the machine (#400).
- Reads that return files. An operation with `response: { format: "file" }` saves a PDF, an image or any other file under `--files-dir`, given on the CLI or where `mcp` or `serve` starts, and answers with its name, type, size and SHA-256. `add --response-file` learns one. Shared specs cannot use it (#291, #400).
- `--format csv|tsv|jsonl` and `--out <file>` on `call` and `result` export every row, past the output cap. An existing file is replaced only with `--overwrite` (#400).
- `api-anything sessions` lists the stored sign-ins, where each came from and when it ends. `status` and `site_status` warn about one that has expired or ends within 3 days (#400).
- `call --trace`, and `trace` over MCP and in the library, list each attempt a call made, with its tier, class, status, reason and time (#400).

### Changed

- `mcp` and `serve` keep Chrome open for two minutes after a call instead of 3 seconds, so calls that follow each other no longer start it again. In a benchmark with calls 5 seconds apart, each further in-page call took 0.10 CPU-seconds instead of 0.59. Another api-anything process that needs the profile gets it at once (#394).
- A sign-in that could not be renewed is not tried again in the browser for 10 minutes while the session is the same. A login ends the wait (#398).
- Each kept answer has its own sealed file in `results/`, instead of all of them in `results.json`. Keeping a 692 KB answer took 5.5 ms of CPU instead of 230 (#398).
- `setup` writes an entry that replaces `npx` with the server, so no npm process stays in memory beside it: about 97 MB less per server on a Mac. Run `api-anything setup` again to move an existing entry. Windows keeps the `npx` form (#398).
- Idle servers with verification on share when they next ask the registry for something to verify, and stop once the day's limit is spent (#398).
- The MCP server gives the calls in flight up to 3 seconds to finish when it is told to stop, then closes Chrome (#394).

### Fixed

- A call that may send no cookies no longer loads the site's home page with the profile's cookies first (#394).
- `node-html-parser` and `hono` are updated past their open security advisories (#393).
- A page cut off inside a table keeps all its rows and cells (#393).
- A call that works prints nothing on stderr. The unpublished 0.8.1 printed a library warning on each call (#398).
- Ten bundled operations of edX, Khan Academy, Lever, Ashby, Workable, Craigslist, Gumtree and Flashscore pass the live check again (#396).
- The Python client trims spaces in `fields="title, url"` (#385).

## 0.8.1, 2026-12-21

Not published on npm: 0.9.0 includes it.

### Added

- `response.failureWhen` lets a spec mark an HTTP 200 response that carries an application-level failure. A matching response returns `ok: false` with the matched path, and a write that matches is still held by the write ledger so it is not repeated unchecked (#308, #348).
- `call` and `batch` take `--timeout <duration>`, such as `30s` or `2m`, or `API_ANYTHING_TIMEOUT_MS`, from 1s to 10m. The flag wins over the variable (#311, #370).

### Changed

- A direct 429 pauses only the operation that got it, and a `Retry-After` cooldown is capped at 30 minutes (#315, #349).
- Async job ids are 32 hex characters, 128 bits, instead of 8 (#351).
- Tier 1 refuses a redirect to a local or private address on another host. Redirects on the same host are unchanged (#350).
- The generic MCP `call` tool and the per-op tools build job keys the same way, so an identical call already in flight joins its job whichever tool started it (#365).
- Parameter examples and defaults are left out of the served and exported OpenAPI document, since they can hold private values (#356).

### Fixed

- Credential-looking argument values the caller passed are redacted from call results, forced-heal diagnostics and `--dry` previews, and credential-shaped check arguments stay out of `verify` records and printed output (#360, #361).
- A JWT or provider key is treated as a literal credential whatever its field is called. A local spec whose request template holds a literal credential is refused at load, and a shared parameter `example` or `default` cannot hold one (#355, #358, #359).
- A corrupt or truncated gzip response is reported as an error, not drift, so it writes no heal mark. A write that hits one still reports `may_have_applied` and is not retried (#364).
- A missing key store is no longer cached for the life of the process, so a long-lived process picks the key up once it appears (#352).
- A malformed `baseUrl` in one site no longer crashes graph building for the whole catalog (#376).
- Appends to `heals.jsonl` take the same lock as the other ledgers, so concurrent heal runs cannot interleave or lose lines (#377).
- `serve --print-config --port 0` shows port 0 instead of 8787 (#381).
- Seal tests restore the process environment in place, which fixes their failures on Node 24.24 (#357).
- Windows test fixes for `pathToFileURL`, `USERPROFILE` and POSIX file mode assertions (#363, #369).

## 0.8.0, 2026-12-17

### Added

- The first bundled write: GitHub's `starRepo` stars a repository on your own account. It needs your
  sign-in (`api-anything login github.com`) and `--allow-writes`, and its readback reads the repository
  page's star button, so a call that landed says `applied`. It was learned from intercepted, aborted
  requests, then sent once on a repository of the caller's own: `applied`, over plain HTTP.
- Registry: an idle install's background verification now also takes a candidate of a new site when
  enough other networks had searched for its domain before anyone shared it. Until now it took one only
  on a site that already had a live operation, which left 76 of 79 recent candidates with no second
  caller.
- Registry: a maintainer's review queue. `GET /v1/admin/review` lists the versions held for review with
  their reasons, `GET /v1/admin/versions/:hash` shows one with its operation, and `registry/review.ts`
  prints the queue and sends the decision. The queue could be read only from the database before.
- `/v1/stats` counts the candidates no other install has confirmed (`uploads.unconfirmed`) and the
  community sites served with no live operation yet (`community.unconfirmed`).
- `API_ANYTHING_CDP=chrome` attaches to the Chrome you have open (Chrome 144 or later, with remote
  debugging allowed at `chrome://inspect/#remote-debugging`), and `API_ANYTHING_CDP_SESSIONS=user` runs
  your own and the bundled operations in that browser's own context, with the sign-ins it holds. An
  operation from the catalog, `learn_site` and an operation an agent learned keep a separate signed-out
  context. A write that needs its page and a read whose steps act on the page are refused there. Against
  a real Chrome (159, macOS) the endpoint was found from `DevToolsActivePort`, and a signed-in read
  after Allow is still untried there.
- Three more bundled sites from the demand list, learned from a home connection because each refuses a
  cloud address on some page: Target (`getProduct` by TCIN; its search stays behind a CAPTCHA), Amazon
  Canada and Amazon India (`search`, first page). All three answer over plain HTTP.
- Two bundled sites from the catalog's demand list, each with two reads that answer over plain HTTP:
  KAYAK (`getRouteDeals`, `getRoutePrices`) and Kiwi.com (`getRouteDeals`, `getAirport`). They read the
  sites' public route pages, so they list featured fares and are not a search by travel date.
- With sharing on, an install counts three things and sends the counts with its reports: writes called
  with `allowWrites`, writes refused for want of it, and `learn_site` requests refused because they are
  no read. Each is a name and a number with no site or operation, and `/v1/stats` shows the week's totals
  as `writes`. Needs migration `0015`.

### Changed

- A minimum interval between calls now applies to every host, with no exception for loopback or LAN
  addresses (#281).
- `API_ANYTHING_MAX_BODY_BYTES` sets the HTTP response body cap, from 1 to 256 MiB. The default stays
  32 MiB (#296).
- MCP `structuredContent` is bounded at 100,000 characters. A larger answer stays in the text content,
  and the structured copy becomes a short stub (#325).
- A finished job's result no longer stays in memory without limit (#301).
- `truncation` in a result is given as counts as well as a sentence (#278).
- Dependabot now opens weekly updates for npm and GitHub Actions, and CI fails on npm audit
  advisories (#298, #324).

### Fixed

- Context keeps a site whose whole name is in the query even when none of its operations clears the
  score filter (#342).
- A read retries on a transient 5xx. A non-retryable 4xx, such as 405 or 418, now returns
  `retry: "no"` with `fix_args`, and a 408 returns `after_wait` (#283, #343).
- A call-only 404 on a read asks about the args before it names heal (#286).
- HTTP 204 and 205 are classified as no content, not drift. Control characters stay out of the
  `reason` a person reads (#274, #276).
- Timeout errors report how long the timed step ran, transport failures name which error happened,
  and an oversized URL is refused before it is sent (#282, #284, #285).
- JSON result cursors advance correctly through escape-heavy text (#240).
- HAR imports learn operations read-only, scope response cookies, and keep body text out of save
  errors (#280).
- On a cross-origin redirect, static credential headers are dropped, and an off-site cookie ref is an
  error. Through a proxy, a cleartext request whose body carries a credential-shaped value is refused
  (#303, #323, #327).
- A `serve` bind that is not loopback keeps its Host check. Registry JSON reads and the sitemap send
  `nosniff`, and the registry home page's search uses the same limiter and query cap (#299, #304,
  #305).
- Before uploading a proven op, the store is read again, and the upload is refused if the op changed.
  A saved graph cache whose nodes are malformed is rebuilt. An embedded regex that cannot compile is
  refused (#288, #321, #326).
- dominos-au uses a per-call id, with two guards over every spec (#294).

### Sites and docs

- Public GitHub integration uses the official REST APIs, and public Hugging Face Hub listing
  operations were added (#239, #241).
- Google Flights `search` and `top` quote prices in the caller's currency (#293).
- The bundled counts are 122 sites and 373 read operations (#289).
- The README and package metadata link the website, apianything.sh. The README lists the awesome
  lists that merged api-anything under Listed in (#237, #292, #306).
- The Python metadata and docs name every supported Python minor version (#290).

## 0.7.0, 2026-12-08

The notable changes merged to `main` since 0.6.1.

### Added

- `api-anything client <site> --lang ts [--out <file>]` writes one typed TypeScript function for each read of a site. Each function calls `call()`, so tiers, repair and sessions work as before. The command refuses to write a client that contains a live credential (#230, carried from #222). Thanks to @Omix01.
- `api-anything ops <site> --openapi [--out <file>] [--url <url>]` prints an OpenAPI document for one site's reads. It sends no request, and it refuses to export one that contains a live credential (#231, carried from #223). Thanks to @Omix01.
- `api-anything add <site> <op> --har <file> --example k=v` learns an operation from a HAR 1.2 export, with no browser and no network (#224). Thanks to @Omix01.
- A bundled npm registry site with seven reads: `searchPackages`, `getPackage`, `getVersion`, `getLatestVersion`, `getVersions`, `getDependencies` and `getDownloads` (#228, carried from #227). Thanks to @Abdodiab2005, whose first contribution this is.
- Zoho Books: 25 signed-in reads (#212). Thanks to @Omix01.
- A walled read can open its own page in the login window (#214). Thanks to @Omix01.
- A local write can upload a file: a `file` param is sent as real multipart/form-data (`photo=@path --allow-writes --files-dir DIR`). The CLI reads only files inside `--files-dir`. MCP and REST take one top-level `file` argument, and only when the client declares the `io.modelcontextprotocol/files` capability (#233, carried from #225, closes #142). Thanks to @Omix01.
- `gemini-extension.json`, so Gemini CLI can install the MCP server as an extension (#235).
- `examples/integrations/`: runnable examples for the OpenAI Agents SDK, LangGraph, the Vercel AI SDK, Mastra, CrewAI, LlamaIndex and Pydantic AI, plus MCP config files for seven coding apps (#234). Each example has a `--check` mode that needs no API key. The README also shows `npx skills add goodnight000/api-anything` to install the agent skill alone.

### Faster

- A performance pass over the engine, runtime, storage, CLI and Python SDK (#219). On the PR's benchmark suite the geometric mean speedup is 3.17x over 33 workloads, with no output mismatches. `--version` and `--help` no longer load the command and MCP modules, and the Python `Client` keeps HTTP connections open between calls.
- Path steps compile once per response in classify, changes and extract (#220).
- A discovery call parses each unchanged site spec once (#215), and graph node words are split once per query (#210). A call that keeps no answer skips the results store (#209).
- Long-lived servers (`mcp`, `serve`) keep site connections warm for 30 seconds (#203).

### Fixed

- google-flights `priceCalendar` returns the requested dates, through a new optional `response.range` filter (#221, carried from #218). Thanks to @Omix01.
- A 200 page titled `Verifying...` is now a wall, not missing data (#229, carried from #226). Thanks to @Omix01.
- A CAPTCHA widget counts as a wall only when the page has no data (#216). Thanks to @Omix01.
- A read whose data sits only in hidden markup now reports drift and asks for a re-learn, instead of a browser heal that reads the same hidden copy. `x.getTweet` reads the status page's meta tags (#207). Thanks to @Omix01.
- Site fixes: aldi (#197), workable (#202), gumtree (#201), eventbrite (#200), and booking and allrecipes start at tier 2 (#198, #199, #204). Thanks to @Omix01.

### Docs and tests

- The Claude Code plugin install and three prompts to paste into an agent (#208). The prompts are deduplicated and the Windows steps clarified (#213, thanks to @NginxL).
- dominos-au gets examples and notes, so `verify` can run it (#195, thanks to @stan270).
- A test for the Windows DPAPI key store, using a fake `powershell.exe` (#196, thanks to @Omix01).
- A CI check that stops a reviewed PR from growing far past its first-reviewed size (#205).

## 0.6.1, 2026-12-04

A patch release: the multipart codec merged after 0.6.0, new client docs, and test fixes.

### Added

- `llms-install.md`, so an agent such as Cline can set up the MCP server from one file, and `docs/blog/` with a
  write-up of the benchmark, a tutorial, and lessons from the comparison.
- `docs/CLIENTS.md`: copy-paste MCP entries for Claude Code, Cursor, VS Code, Claude Desktop, Windsurf,
  Cline, Codex and Gemini CLI, with one-click install links for Cursor and VS Code.
- `docs/ACTIONS.md` and `examples/github-actions/hn-mentions.yml`: a scheduled read in a GitHub Actions
  workflow.
- Operations whose request body is `multipart/form-data` can be learned and replayed. A body the codec
  can't parse is refused, and a value that would break out of its part is refused (#170). Thanks to
  Omix01.
- A 400x400 PNG of the logo (`docs/media/logo.png`) for directories that don't take SVG.
- README: install buttons, a manual config snippet, a comparison with browser agents, and a list of
  where the project is listed.

### Fixed

- Two test fixes: `--print-config` no longer fails when `API_ANYTHING_BROWSER` is set (#190, thanks to
  lh-ops), and the serve test's HTTP helper decodes responses as a stream (#192).

## 0.6.0, 2026-12-03

The changes below are everything merged to `main` since 0.5.0.

### Added

- Run the browser tiers in a browser you already run, over its DevTools port
  (`API_ANYTHING_CDP`). The sign-in window opens in that browser, so a challenge or a consent page
  can be cleared there.
- Operations whose answer arrives as server-sent events can be learned, called at every tier and
  healed. Tier 1 decodes a zstd event stream as it arrives, and says so when your Node cannot.
- Spec `aliases`: a search for `imdb.com` now finds the bundled imdb spec, which is filed under the
  domain its requests go to.
- Cookie-consent walls: a read that lands on a consent page is an error that names it, and answering
  it once in the sign-in window is enough.
- Live verification: every bundled operation is checked against the real site once a day, and one
  tracking issue lists the operations that failed twice in a row.
- Shared operations made with `add` get their clean replay, and the uploader is told when one is held
  for review.
- `--wait` on `mcp` and `serve` sets how long a call runs before it answers with a job. Thanks to
  Antonio Amore AKIKI.
- Wait steps can end on a selector's state or on text in the page, with a time limit. Thanks to
  Omix01.
- `find_context` (MCP) and `api-anything context` (CLI): a local graph of the sites and operations you
  have, searched without calling any site. A write is never offered as the next call. Thanks to Omix01.
- `API_ANYTHING_NO_PROXY` accepts CIDR blocks and wildcard hosts, and `API_ANYTHING_CDP` can be set
  together with `API_ANYTHING_PROXY`.
- MCP `call_operation` takes `maxTier`, and a `raise_tier` step names it.

### Fixed

- A remembered tier 3 escalation no longer wedges a read. A redirect to a sign-in page at tier 3 is
  reported as auth, not as an error.
- `learn` and `add` no longer refuse every page on a site whose cookie stores the page URL (reported
  by pumhood).
- `learn_site`'s `captures` input produced invalid JSON Schema and Claude dropped the tool. It is a
  plain array now (reported by support677).
- A slow cold start no longer closes a new browser context mid-launch.
- Windows: a Chrome profile lock and a `pathToFileURL` test failure. Thanks to Omix01.
- In an attached browser, each run starts with exactly the cookies of its site that it may carry, and
  logout leaves none of them behind.
- A browser run never reads an event stream with no size cap.
- The sign-in window no longer answers `ok` when only analytics cookies were set.
- Four stale examples (aldi, gumtree, hays, workday) were replaced with current listings.

### Changed

- The author is named in the README and in the npm, PyPI and plugin manifests.

### Known issues

See the open live verification issue for operations that currently fail from a cloud address (for
example `youtube.getVideo`, `booking.searchHotels`, `allrecipes.searchRecipes`).

## 0.5.0, 2026-11-22

### Added, changed and fixed

- Site traffic through `API_ANYTHING_PROXY` at every tier, never registry traffic (#147).
  0.4.0 and earlier ignore the proxy variables and connect directly (#153).
- Less repeated parsing and response work on reads (#152); throttled calls stop rather than open
  Chrome, challenged `learn_site` runs finish sooner, and headless Linux keeps cut answers (#148).
- YouTube search reads the lockup layout; X accounts without a typed badge no longer drift (#149).
  Filled Rest.li values keep their captured encoding, including LinkedIn URNs (#145).
- Security fixes: shared specs cannot write as the caller, registry review cannot be skipped, and
  local credentials and addresses stay local (#143). Response bodies are capped before buffering
  (#133), deep bodies answer `error` rather than `drift` (#103), and the regex gate is tighter (#124).
- Cross-process locks never run unlocked or admit two holders (#127, #140); sealing fails closed
  when Secret Service is down (#130). Unreadable settings fail closed, and corrupt-file errors do
  not quote contents (#128, #131, #139).
- Strict-scan reports name knowingly allowed credential classes, never values (#134); registry
  searches are rate-limited before D1 reads and return a retry delay (#132).

## 0.4.0, 2026-11-06

### Added and changed

- `api-anything serve` (#120): REST, `/openapi.json` (OpenAPI 3.1, one typed path per read) and MCP
  over HTTP at `/mcp`, on loopback with a bearer token, a shared limit on running calls, and Host and
  Origin checks. docs/SERVE.md.
- A Python client in `python/` (#114), installed from this repository (not on PyPI yet): `Client`,
  tools for agent frameworks, typed code generation. docs/PYTHON.md.
- Output schemas on the MCP tools (#115); `data` is left open so a repaired operation never fails a
  strict client.
- `--changes` / `--changes-only` with `--watch <name>`, `--max-age`, a per-site request budget, and
  `shutdown()` for scripts (#117).
- Sessions, captures and snapshots encrypted at rest with a key in the OS keychain (#108, #118).
- Setup asks which agents to connect (#112); background verification is its own opt-in, default no,
  and local-only mode stops all registry traffic (#110); `setup --pin` (#109); a site's first browser
  cookie import needs a person, approved per domain and profile (#111) (#121).
- The catalog: an install funnel in `/v1/stats`, and `/v1/try` for a few public reads with no
  install (#116, #122). Deployed 2026-11-06 with migrations 0008 to 0010; all 114 bundled sites seeded.

### Breaking

- `setup` with no terminal and no `--agents` connects no agent; it prints the command for each.
  Scripts pass `--agents <name>` or `--agents all`.
- A first `login` from a browser profile with no terminal is refused. Use `--window`, `--cookies`,
  or `API_ANYTHING_ALLOW_IMPORT=<domain>`.
- Sealed files start with a non-JSON line, so 0.3.2 refuses them. Don't delete them to downgrade;
  `logout <site>` and log in again instead.

## Earlier releases

0.4.0 is the first release the official MCP Registry can list. Older versions are on npm.
