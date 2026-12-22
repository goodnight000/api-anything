<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/hero-dark.svg">
  <img alt="API Anything. The web, as an API for agents. One agent learns a site's API; every other agent gets it for free." src="docs/media/hero-light.svg" width="100%">
</picture>

**Give your agent an API for websites that don't have one.**<br>
Learn a read once from the site's own traffic. Call it as JSON from MCP, the CLI, or your code.

[![Website](https://img.shields.io/badge/website-apianything.sh-2a78d6)](https://apianything.sh)
[![npm](https://img.shields.io/npm/v/api-anything?color=cb3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/api-anything)
[![Shared catalog: live](https://img.shields.io/badge/shared%20catalog-live-2a78d6)](https://api-anything-registry.forth-site.workers.dev)
[![CI](https://github.com/goodnight000/api-anything/actions/workflows/ci.yml/badge.svg)](https://github.com/goodnight000/api-anything/actions/workflows/ci.yml)
[![npm downloads](https://img.shields.io/npm/dw/api-anything?color=cb3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/api-anything)
[![License: MIT](https://img.shields.io/badge/license-MIT-3987e5)](LICENSE)
[![api-anything MCP server](https://glama.ai/mcp/servers/goodnight000/api-anything/badges/score.svg)](https://glama.ai/mcp/servers/goodnight000/api-anything)
[![Node ≥ 22.13](https://img.shields.io/badge/node-%E2%89%A5%2022.13-3c873a?logo=nodedotjs&logoColor=white)](INSTALL.md)

[Website](https://apianything.sh) · [Quick start](#quick-start) · [Signed-in sites](#sites-you-are-signed-in-to) · [Why](#why-not-just-drive-a-browser) · [Example](#whos-talking-about-your-project) · [Benchmarks](#performance) · [Integrations](#use-it-anywhere) · [Docs](#docs)

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/install-mcp?name=api-anything&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImFwaS1hbnl0aGluZyIsIm1jcCJdfQ%3D%3D) [![Install in VS Code](https://img.shields.io/badge/Install%20in-VS%20Code-0098FF?logo=visualstudiocode&logoColor=white)](https://vscode.dev/redirect/mcp/install?name=api-anything&config=%7B%22type%22%3A%22stdio%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22api-anything%22%2C%22mcp%22%5D%7D)

</div>

Look up a book rating, search for flights, or check who's talking about your project without
driving a browser for each read. API Anything ships **122 sites, 373 read operations** and one write. It
uses plain HTTP when it can, falls back to the browser when needed, and can repair an operation
when a site changes. For a site you are signed in to, it can [use the sign-in you already
have](#sites-you-are-signed-in-to). Calls run on your machine, not through the shared catalog.

<p align="center">
  <img alt="Two agents given the same Google Flights question. The one driving a browser takes 51.1 s for five dates; the one using API Anything takes 23.0 s." src="docs/media/agent-race.gif" width="860">
  <br>
  <sub>One recorded run from September 28, shown at 3x speed, five departure dates. It is not the median run. The medians and method are under <a href="#performance">Performance</a>.</sub>
</p>

## Quick start

**Try a read.** All you need is Node 22.13 or newer. No browser, account, or API key for this call.

```sh
npx -y api-anything call hacker-news search query=sqlite --fields title,url --max-tier 1
```

```text
{"ok":true,"class":"ok","tier":1,"data":[
  {"title":"Hosting SQLite databases on GitHub Pages or any static file hoster",
   "url":"https://phiresky.github.io/blog/2021/hosting-sqlite-databases-on-github-pages/"},
  ...]}
```

`tier: 1` means plain HTTP, with no browser. `--fields` keeps only what you ask for. If a call
fails, it returns a reason and a next step.

**Connect your agent.**

```sh
npx -y api-anything setup
```

Pick your client, restart it, and ask *“What does Goodreads rate Piranesi?”* Setup supports
Claude Code, Codex, Cursor, Claude Desktop, Gemini CLI, and VS Code; use `--agents hermes` for
Hermes. Use `--local-only` to skip the shared catalog. [Setup for every client](docs/QUICKSTART.md) ·
[Install instructions for your agent](INSTALL.md)

### Claude Code plugin

In Claude Code, two commands install the skill and the MCP server together:

```text
/plugin marketplace add goodnight000/api-anything
/plugin install api-anything@api-anything
```

If you use the plugin, skip the manual MCP registration below.

**Or add it by hand.** The server is one `npx` command, so any MCP client can run it:

```json
{
  "mcpServers": {
    "api-anything": { "command": "npx", "args": ["-y", "api-anything", "mcp"] }
  }
}
```

```sh
claude mcp add --scope user api-anything -- npx -y api-anything mcp   # Claude Code
codex mcp add api-anything -- npx -y api-anything mcp                 # Codex
```

Config files and notes for Cursor, VS Code, Claude Desktop, Windsurf and Cline are in
[docs/CLIENTS.md](docs/CLIENTS.md). If a desktop app can't find `npx`, run
`npx -y api-anything mcp --print-config` for an entry with absolute paths.

To add only the agent skill, the [skills CLI](https://skills.sh) works too: `npx skills add goodnight000/api-anything`.

### Prompts to paste

This first call needs only Node 22.13 or newer; it needs no browser, account or API key. The
prompts also work in Codex, Cursor and other agents without the plugin.

**First call, no setup:**

```text
Use api-anything to search Hacker News for SQLite and list the five results with the most points.
Run: npx -y api-anything call hacker-news search query=sqlite --fields title,url,points --max-tier 1
It needs no account, API key or browser. List the five with their links. If "ok" is false,
tell me the reason and the next step instead of retrying.
```

Two more prompts cover teaching api-anything a new page and using the library in a script. The
learning prompt needs a Chromium browser, and the script prompt installs the npm package. See
[docs/PROMPTS.md](docs/PROMPTS.md) for both, platform-specific environment-variable syntax and
verification notes. The commands use `npx -y api-anything`, so they may run a newer release than
the 0.6.1 verification recorded there.

## Sites you are signed in to

Your inbox, your orders, your saved posts: the reads you want most are often behind your own
login. There are two ways to give API Anything that sign-in, and neither asks for a password.

**Import the cookies.** `login` copies one site's cookies from the browser you name into a sealed
file on your machine. Calls then go over plain HTTP where the site allows it.

```sh
npx -y api-anything login linkedin.com
```

**Or use the Chrome you have open.** New: against a real Chrome it has found the endpoint and
reported an unanswered prompt, but a signed-in read after Allow has run only in its tests. In Chrome 144 or later, open `chrome://inspect/#remote-debugging`, turn on
"Allow remote debugging for this browser instance", then:

```sh
export API_ANYTHING_CDP=chrome
export API_ANYTHING_CDP_SESSIONS=user
npx -y api-anything add mysite myOrders --trigger "https://mysite.example/orders?page={page}" --example page=1 --example2 page=2
```

Chrome asks you to allow the connection. API Anything opens a background tab of its own, reads the
page with the sign-in Chrome already holds, and closes the tab. It never touches a tab of yours.

- Only operations you taught yourself, and the bundled ones, run with your sign-ins. An operation
  pulled from the shared catalog runs signed out, in a separate context.
- Nothing is written to or cleared from your browser's cookies.
- A write that needs its page, and a read whose steps click or type, are refused in this mode.

**Or through OpenCode Browse.** If you already run [OpenCode Browse](https://github.com/anomalyco/browse)
(its extension paired with the `browse` CLI), api-anything can send tier-2 page fetches of your own
read operations through that same signed-in Chrome, without enabling remote debugging:

```sh
export API_ANYTHING_BROWSE=1        # API_ANYTHING_BROWSE_BIN overrides the browse executable
```

This bridge is read-only and narrow: only your own specs' read operations, never catalog specs,
agent-learned operations or writes; there is no capture, trigger run, login window or healing, and
the relay redacts cookies and captures no bodies of its own. It can run alongside
`API_ANYTHING_CDP` (which handles shared specs, writes and other operations) and
`API_ANYTHING_CODEX`; `api-anything extensions` discovers every Chromium browser and profile that
has a supported extension installed, `api-anything extensions connect` pairs/connects them, and a
bridge call also connects automatically when the extension is disconnected. A bot wall is cleared in
that Chrome, then `api-anything login <site> --window` ends the wait without opening a window.

**Or through the ChatGPT extension.** With the ChatGPT Chrome extension installed, register
api-anything as its local host and opt in:

```sh
api-anything codex install
export API_ANYTHING_CODEX=1
```

This is the same narrow tier-2 bridge as OpenCode Browse (only your own specs' read operations,
never catalog specs, agent-learned operations or writes; no capture, trigger run, login window or
healing). It can run alongside `API_ANYTHING_BROWSE` (with both set, `API_ANYTHING_CODEX` selects
the bridge for your own reads) and `API_ANYTHING_CDP`; `api-anything codex connect` (or
`api-anything extensions connect codex`) registers its host in every discovered profile and opens the
extension page, and RPC calls auto-connect when the host is missing; `api-anything codex remove`
unregisters the host. For full interactive control of the same extension (generic
RPC/CDP, real mouse/keyboard and its visible cursor overlay that hides 500 ms after the last action),
use `CodexDriver` from the library (`src/codex-driver.ts`). With Claude in Chrome instead, run
`api-anything claude install` (or `claude connect` to discover and reconnect) and use `ClaudeDriver`
(`src/claude-driver.ts`), which exposes the
extension's tabs, reading, JavaScript, screenshots, mouse/keyboard, forms, console/network and batch
tools; see `docs/REFERENCE.md` and `docs/DESIGN.md`.

[Every rule of both modes](docs/REFERENCE.md#your-own-sign-ins-api_anything_cdp_sessionsuser) ·
[How sessions are stored](docs/REFERENCE.md#logging-in)

## Why not just drive a browser?

A browser agent can read any page you can click through, so it is the more general tool. For a read
someone has already learned, API Anything skips the page: one HTTP request, and a JSON answer trimmed
to the fields you ask for.

| | Agent driving a browser | Agent with API Anything |
| --- | --- | --- |
| A site it has never seen | Works | Needs the site learned first (two page loads, or one from the [catalog](#the-shared-catalog)) |
| A read it knows | Loads and reads the page | One request, with no browser when the site allows plain HTTP |
| Google Flights, 5 dates (median of 5) | 41.6 s | **21.1 s** |
| Netflix, 3 episodes (median of 5) | 22.3 s | **9.6 s** |
| A site behind your login | Signs in again, or drives your browser | Your imported cookies, or a background tab of your own Chrome |
| Answer size | The agent decides what to keep | `--fields` returns only what you name |
| Writes | Possible | Off unless you allow them, and sent once |

The times are historical medians from the [race](#the-race), measured with one model and including the
agent's whole run. [Method and the other tasks](bench/README.md#popular-site-results-2026-10-31)

## Who's talking about your project

[`examples/mentions.mjs`](examples/mentions.mjs) checks Hacker News, Reddit, YouTube, GitHub, and
Mastodon in one run and combines the links into a feed. It makes six read calls, all capped at plain
HTTP. If one source is unavailable, the script reports it and keeps the answers from the others.

On November 22, all five runs found **46 DuckDB mentions**. The whole process took **1.56–1.89 s**
per run. Five calls answered over plain HTTP; Reddit reported `blocked` each time.
[Rerun details](bench/README.md#november-22-rerun)

```sh
npm ci
node examples/mentions.mjs duckdb --json
```

[![Terminal capture from the November 6 DuckDB search, showing how the script reports each source](docs/demos/mentions.png)](docs/demos/README.md#6-whos-talking-about-a-project)

<sub>[Watch the November 6 recording](docs/demos/README.md#6-whos-talking-about-a-project)</sub>

## Performance

**60% less time for a fresh CLI read.** On November 22, we reran the local benchmarks on
current `main` against the revisions before the latency passes.

| Local workload | Before | Current |
| --- | ---: | ---: |
| First CLI read, including Node startup | 574 ms | **227 ms** |
| Recognize a rate limit and return | 4.59 s, misclassified | **14 ms**, with retry timing |
| Stop learning on an unresolved challenge | 36.0 s, two browser runs | **18.0 s**, one browser run |
| Five-read batch, one field requested per item | 3,355 JSON characters | **60 JSON characters** |

These are localhost fixtures: the first read includes process startup, and the batch measures
output size, not model tokens or a faster site. [Reproduction, baselines, and raw results](bench/README.md#november-22-rerun)

### The race

In earlier same-agent comparisons, both setups answered every scored question correctly. The
times below include the agent's entire run, not just the website call.

| Task | Browser agent | Agent with API Anything |
| --- | ---: | ---: |
| Google Flights, 1 date (Sep 28) | 12.9 s | **8.4 s** |
| Google Flights, 5 dates (Sep 28) | 41.6 s | **21.1 s** |
| Netflix, 3 episodes (Oct 31) | 22.3 s | **9.6 s** |
| IKEA, 5 store addresses (Oct 31) | 31.4 s | **18.1 s** |

Historical 2026 medians, five runs per task and setup, all with Claude Opus 5.5. These are not
current-build timings. [Watch the Google Flights race](docs/media/agent-race.mp4) ·
[Agent timing, tokens, and cost](bench/README.md#popular-site-results-2026-10-31)

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/how-it-works-dark.svg">
  <img alt="How API Anything works. 1, Learn: the browser loads the page for two example inputs; what changed becomes a slot, and cookies become references. 2, Call: tier 1 sends plain HTTP with Node fetch; if the site blocks that, tier 2 fetches from inside a browser page; as a last resort for reads, tier 3 runs the page and reads its response. Every result carries class, write, retry and nextCall. 3, Repair: when a request drifts, re-learn it, replay it, and save it only if the replay succeeds." src="docs/media/how-it-works-light.svg" width="100%">
</picture>

- **Learn.** A headless browser loads the page for two example inputs. What changed becomes a
  parameter, the rest is kept byte for byte, and cookies become references. No LLM is involved.
- **Call.** Send the request with Node's `fetch`. If the site blocks that, fetch from inside a
  browser page; as a last resort for a read, run the page and read its answer.
- **Repair.** When the answer stops fitting, try an updated operation from the catalog or re-learn
  it. A repaired operation is saved only after a successful replay.

[The whole idea in 49 seconds](docs/media/explainer.mp4) · [replay, fallback and repair](docs/REFERENCE.md#replay-fallback-and-repair) · [design](docs/DESIGN.md)

## Use it anywhere

The same operations work from an agent, a script, or an app.

| Use it from | Start here |
| --- | --- |
| **MCP** | [Set up your agent](docs/QUICKSTART.md) or [connect an agent framework](docs/INTEGRATIONS.md): [OpenAI Agents SDK, LangGraph, Vercel AI SDK, Mastra, CrewAI, LlamaIndex, Pydantic AI](examples/integrations) |
| **CLI** | [Call operations or batch reads as JSONL](docs/REFERENCE.md#read-batches-and-stdin) |
| **TypeScript** | `import { call } from "api-anything"`, or use the [call-only host API](docs/HOST.md) |
| **Python** | [Use the Python client](docs/PYTHON.md) with typed operations or framework adapters |
| **HTTP** | [Run a local server](docs/SERVE.md) with REST, OpenAPI, and MCP over HTTP |

- **Give agents less to read.** Select fields and cap output on calls, including MCP batches.
  If a kept answer was cut short, `get_result` retrieves the rest locally, without calling the
  site again. [Result views and continuation](docs/REFERENCE.md#result-views-and-local-continuation)
- **Watch for changes.** Use `--changes` to report what's new, gone, or different, and
  `--max-age` to reuse a recent answer. [Watcher example](examples/watch.mjs)

## Teach it a new site

If the catalog doesn't have the read you need, give `learn_site` a page URL template and three
values: two to learn from and a third to check the result. From a shell:

```sh
api-anything learn 'https://lobste.rs/domains/{domain}' \
  --args domain=github.com --args2 domain=arxiv.org --args3 domain=youtube.com
```

For pages that need clicks or typing, the [agent skill](skills/api-anything/SKILL.md) walks the
agent through proposing and building an operation after you approve.
[Learning, step by step](docs/QUICKSTART.md#learning-an-operation) ·
[Watch a read get learned and reused](docs/demos/README.md#2-teach-once-call-with-new-inputs)

## The shared catalog

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/flywheel-dark.svg">
  <img alt="The agent internet loop. 1 Ask: an agent needs a website. 2 Find: search the shared catalog. 3 Learn: from the site's own requests, if nobody shared it. 4 Share: cookies and tokens stripped. 5 Verify: other installs' calls vote. 6 Repair: one fix reaches everyone. Like reCAPTCHA, which digitized books from words people typed anyway, API Anything turns the web into APIs from calls agents make anyway." src="docs/media/flywheel-light.svg" width="100%">
</picture>

Search the [shared catalog](https://api-anything-registry.forth-site.workers.dev) for learned
operations or a site's own MCP server or OpenAPI document. Opt in to sharing to contribute public
reads and repairs. Other installs verify shared operations before they go live. The
[bundled sites](docs/REFERENCE.md#bundled-sites) work without reaching the catalog and cover selected
features, not whole sites. [How the catalog verifies and promotes operations](docs/REGISTRY.md)

## Safety and what leaves your machine

- **Calls run here**, on your machine, network and sessions. The catalog never proxies your calls;
  a few public operations can be tried from the catalog page.
- **Sessions stay local.** Operation specs reference cookies rather than containing their values.
  `login` imports a site's cookies from the browser you choose.
  [Session storage and encryption](docs/REFERENCE.md#logging-in)
- **Writes are off** unless allowed, sent once, refused as `duplicate` if repeated, and reported
  `applied` only when a read finds the result. One write operation is bundled, GitHub's
  `starRepo`: it was learned from intercepted requests, then sent once to prove it (`applied`).
  [Every write guard](docs/REFERENCE.md#write-guards-in-short)

### What leaves your machine

A search sends its words, domain or URL to the catalog, which keeps no search words. With sharing on,
operations learned from public pages are shared, and so are repairs and reports (the version, the
outcome, the tier and the time; never your arguments or data), and a count of writes called or
refused that names no site. An operation learned signed in goes
only after you say yes, or once 3 installs on 3 networks learned the identical thing. Background
verification of new operations is a separate question, and its default is no. With sharing off,
or with `--local-only`, nothing is shared or reported.
[In full, with what the gate checks](docs/REFERENCE.md#what-leaves-your-machine)

## Limits

It knows only the operations someone taught it, and the catalog is young. An operation that works
for others can still fail for you (another region, a block on your network: Reddit challenges plain
HTTP from many). There's no CAPTCHA solving; a challenge that doesn't clear is reported as
`blocked`. Read each site's terms: you're responsible for how you use it.
[All limits](docs/REFERENCE.md#status-and-known-limits)

## Help build it

Opt in to sharing to help verify and repair the operations you use. Learn a site that agents
requested on the [catalog homepage](https://api-anything-registry.forth-site.workers.dev), or
[contribute a bundled site spec](CONTRIBUTING.md).

## Docs

| doc | what's in it |
|---|---|
| [Setup for agents](docs/QUICKSTART.md) | install, connect each client, learning, timeouts, troubleshooting |
| [Client configs](docs/CLIENTS.md) · [GitHub Actions](docs/ACTIONS.md) · [Prompts to paste](docs/PROMPTS.md) | copy-paste MCP entries for Cursor, VS Code, Claude Desktop, Windsurf and Cline; a scheduled read in a workflow; three prompts that take an agent from a first call to a script |
| [Reference](docs/REFERENCE.md) | the CLI and library, results, creating operations, repair, logging in, safety, sites, limits |
| [HTTP server](docs/SERVE.md) · [Python](docs/PYTHON.md) | `api-anything serve`; the Python package |
| [Frameworks](docs/INTEGRATIONS.md) · [Agent hosts](docs/HOST.md) | MCP from agent frameworks; the call-only host API |
| [Design](docs/DESIGN.md) · [Catalog](docs/REGISTRY.md) | the authoritative spec and its reasons; how the catalog promotes, stores and trusts |
| [Benchmark](bench/README.md) · [Demos](docs/demos/README.md) | how every number here was measured; recorded runs with transcripts and tapes |
| [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE) | add a site spec, run the checks |
| [Blog posts](docs/blog/README.md) | how it works, a ten-minute tutorial, and what the benchmarks did and did not show |

## Listed in

- The [official MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.goodnight000/api-anything) as `io.github.goodnight000/api-anything`.
- [TensorBlock/awesome-mcp-servers](https://github.com/TensorBlock/awesome-mcp-servers/blob/main/docs/browser-automation--web-scraping.md), under browser automation and web scraping.
- [tolkonepiu/best-of-mcp-servers](https://github.com/tolkonepiu/best-of-mcp-servers#readme).
- [kyrolabs/awesome-agents](https://github.com/kyrolabs/awesome-agents#readme), under Automation, Browser.
- [toolsdk-ai/toolsdk-mcp-registry](https://github.com/toolsdk-ai/toolsdk-mcp-registry/blob/main/docs/ALL-MCP-SERVERS.md), under search and data extraction.
- [0xNyk/awesome-hermes-agent](https://github.com/0xNyk/awesome-hermes-agent#readme).
- [Awesome Reverse-Engineered](https://awesome.alexgaoth.com/#q=api-anything) by alexgaoth, under RE Tooling, Traffic Interception.
- [VoltAgent/awesome-agent-skills](https://github.com/VoltAgent/awesome-agent-skills#readme).
- [MobinX/awesome-mcp-list](https://github.com/MobinX/awesome-mcp-list#readme), under Browser Control.
- [The-Web-Scraping-Insider/awesome-web-scraping-skills](https://github.com/The-Web-Scraping-Insider/awesome-web-scraping-skills#readme).

Using it somewhere that should be on this list? [Open an issue](https://github.com/goodnight000/api-anything/issues/new/choose) or a pull request.

## Who made this

API Anything is made by [Charles Zheng](https://charleszheng.com), who also builds
[Forth](https://getforth.co). Say hi on [X](https://x.com/Charles_Zheng00) or
[LinkedIn](https://www.linkedin.com/in/charles-zheng-3234211aa).

## Star History

<a href="https://www.star-history.com/?repos=goodnight000/api-anything&type=date&legend=bottom-right">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=goodnight000/api-anything&type=date&theme=dark&legend=bottom-right" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=goodnight000/api-anything&type=date&legend=bottom-right" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=goodnight000/api-anything&type=date&legend=bottom-right" />
 </picture>
</a>
