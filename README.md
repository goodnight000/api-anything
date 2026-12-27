<div align="center">

<p>
<picture>
  <source media="(max-width: 700px)" srcset="docs/media/hero-phone.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/hero-dark.svg">
  <img alt="API Anything. Website data in one call, no API key. A call to Google Maps for ramen in Vancouver comes back as JSON: KINTON RAMEN ROBSON, rating 4.6, 2,025 reviews. Then the same for Steam, X and IMDb." src="docs/media/hero-light.svg" width="100%">
</picture>
</p>

[![npm](https://img.shields.io/npm/v/api-anything?color=cb3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/api-anything)
[![npm downloads](https://img.shields.io/npm/dw/api-anything?color=cb3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/api-anything)
[![GitHub stars](https://img.shields.io/github/stars/goodnight000/api-anything?color=3987e5&logo=github)](https://github.com/goodnight000/api-anything/stargazers)
[![CI](https://github.com/goodnight000/api-anything/actions/workflows/ci.yml/badge.svg)](https://github.com/goodnight000/api-anything/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-3987e5)](LICENSE)

[Connect your agent](#connect-your-agent) · [Sites](#sites-that-work-out-of-the-box) · [Teach it a site](#teach-it-a-new-site) · [Or a browser?](#compared-with-driving-a-browser) · [Safety](#safety) · [Docs](#docs) · [Website](https://apianything.sh)

</div>

API Anything learns the requests a website's own pages make, and lets your agent, your terminal or
your code call them. You get JSON back, usually without opening a browser.

Try it. You need Node 22.13 or newer, and no account, API key or browser:

```sh
npx -y api-anything call 'https://www.google.com/maps/search/ramen+in+vancouver' --fields name,rating,reviews
```

```text
{"ok":true,"class":"ok","tier":1,"data":[
  {"name":"KINTON RAMEN ROBSON","rating":4.6,"reviews":2025},
  {"name":"Ramen Danbo Robson","rating":4.6,"reviews":5959},
  {"name":"JINYA Ramen Bar - Vancouver Downtown","rating":4.4,"reviews":5190}, ...]}
```

`tier: 1` means plain HTTP, with no browser. If a call fails, the answer says why and what to do next.

## How it works

It finds the one request that brings the data, saves it with a blank in it, and from then on sends only that.

<p>
<picture>
  <source media="(max-width: 700px)" srcset="docs/media/how-phone.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/how-dark.svg">
  <img alt="How it works, on Hacker News search. One: the page sends 16 requests, and one has the data. Two: load it again with another word, and what changed becomes a blank. Three: fill in the blank and send only that request, with no page and no browser. For duckdb it answers: The DuckDB Local UI, 926 points." src="docs/media/how-light.svg" width="100%">
</picture>
</p>

## Why not just curl the page?

The page often doesn't have the answer in it. Google Maps sends `curl` 217 KB without one restaurant.

<p>
<picture>
  <source media="(max-width: 700px)" srcset="docs/media/weight-phone.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/weight-dark.svg">
  <img alt="What curl gets, and what you get here, as squares to scale. Google Flights: 3.9 MB against 2 KB. YouTube: 1.5 MB against 3 KB. Google Maps: 217 KB against 3 KB. X: 15 KB against 1 KB. Measured December 23, 2026." src="docs/media/weight-light.svg" width="100%">
</picture>
</p>

[What is in each of those pages](docs/REFERENCE.md#what-curl-gets-from-the-same-address)

## Sites that work out of the box

<p>
<picture>
  <source media="(max-width: 700px)" srcset="docs/media/wall-phone.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/wall-dark.svg">
  <img alt="A moving wall of the bundled sites in thirteen rows: travel, shopping, homes and cars, food, jobs, developers, research, design and 3D, social, news and search, films and music, money and courses, sport and weather. Among them Google Flights, Airbnb, Amazon, Redfin, Indeed, GitHub, PubMed, X, Reddit, YouTube, Netflix and Yahoo Finance." src="docs/media/wall-light.svg" width="100%">
</picture>
</p>

These are selected reads of each site, not everything it can do. A few need a browser or your sign-in.
[Every bundled site and what it answers](docs/REFERENCE.md#bundled-sites) ·
[The shared catalog](https://api-anything-registry.forth-site.workers.dev), which has more

## Connect your agent

```sh
npx -y api-anything setup
```

Pick your agent, restart it, and ask:

> Find a ramen place in Vancouver with at least 4.7 stars, and the cheapest flight there from SFO on April 15.

Setup knows Claude Code, Codex, Cursor, Claude Desktop, Gemini CLI, OpenCode and VS Code, and Hermes with
`--agents hermes`.

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/install-mcp?name=api-anything&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImFwaS1hbnl0aGluZyIsIm1jcCJdfQ%3D%3D) [![Install in VS Code](https://img.shields.io/badge/Install%20in-VS%20Code-0098FF?logo=visualstudiocode&logoColor=white)](https://vscode.dev/redirect/mcp/install?name=api-anything&config=%7B%22type%22%3A%22stdio%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22api-anything%22%2C%22mcp%22%5D%7D)

<details>
<summary>Claude Code plugin, or add it by hand</summary>

In Claude Code, two commands install the skill and the MCP server together:

```text
/plugin marketplace add goodnight000/api-anything
/plugin install api-anything@api-anything
```

By hand, in any MCP client that can start a local server:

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

If a desktop app can't find `npx`, `npx -y api-anything mcp --print-config` prints an entry with absolute
paths. [Every client's config](docs/CLIENTS.md) · [Agent frameworks](docs/INTEGRATIONS.md) ·
[Instructions your agent can follow](INSTALL.md) · Skill only: `npx skills add goodnight000/api-anything`

</details>

## What you can do with it

```sh
# Turn a search into a spreadsheet
npx -y api-anything call 'https://www.google.com/maps/search/ramen+in+vancouver' --out ramen.csv

# Run on a schedule, and hear only what is new. No X account needed
npx -y api-anything call x listUserPosts screen_name=OpenAI --changes-only --watch openai
```

```ts
import { call } from "api-anything";

const r = await call("google-maps", "searchPlaces", { query: "ramen in vancouver" });
if (r.ok) console.log(r.data); // [{ name: "KINTON RAMEN ROBSON", rating: 4.6, reviews: 2025, ... }, ...]
```

Ask your agent for a job that takes many lookups, and it writes one short program for all of them:

> Find every open engineering job in London at Anthropic, Stripe and Monzo, save them to jobs.csv, and keep
> the search as london-jobs.

From then on it runs without an agent, and `--new` gives only what you have not seen:

```sh
npx -y api-anything run london-jobs --new --out new-jobs.csv
```

[How programs work, and what they cannot reach](docs/REFERENCE.md#programs)

Also: [many calls at once](docs/REFERENCE.md#read-batches-and-stdin) ·
[typed clients](docs/REFERENCE.md#typed-typescript-clients) · [a local HTTP server](docs/SERVE.md) ·
[Python](docs/PYTHON.md)

## Compared with driving a browser

<p>
<picture>
  <source media="(max-width: 700px)" srcset="docs/media/race-phone.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/race-dark.svg">
  <img alt="Time to answer the same question, Claude Code with Opus 5.6, median of 5 runs a side, December 23, 2026. Google Maps: 18.2 seconds with a browser, 5.6 with API Anything. Google Flights: 46.7 against 14.3. YouTube: 10.4 against 9.6, a tie." src="docs/media/race-light.svg" width="100%">
</picture>
</p>

All answers were right except one: a browser run on Flights that hit the 10-minute limit, after Google
kept showing it an error. API Anything cost less on Maps ($0.045 against $0.065) and more on Flights
($0.124 against $0.118) and YouTube ($0.063 against $0.044). It had already learned all three sites. [How this was measured](bench/README.md#december-23-an-agent-with-and-without-a-browser)

A browser agent is the more general tool: it works on a site it has never seen, and can click its way
through any page. API Anything is for the reads you repeat.

## Teach it a new site

Give it a page address with a blank in it and three values, two to learn from and one to check itself:

```sh
npx -y api-anything learn 'https://lobste.rs/t/{tag}' \
  --args tag=python --args2 tag=rust --args3 tag=security
```

It uses a Chromium browser on your machine and no language model. Your agent can do the same with the
`learn_site` tool. [Learning, step by step](docs/QUICKSTART.md#learning-an-operation)

<p>
<picture>
  <source media="(max-width: 700px)" srcset="docs/media/repair-phone.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/repair-dark.svg">
  <img alt="When a site changes, a read that worked fails. API Anything learns the request again, and saves it only if it answers." src="docs/media/repair-light.svg" width="100%">
</picture>
</p>

## Sites you are signed in to

```sh
npx -y api-anything login linkedin.com
```

This copies one site's cookies from the browser you name into a file on your machine. It never asks for a
password. You can also [use the Chrome you have open](docs/REFERENCE.md#your-own-sign-ins-api_anything_cdp_sessionsuser).

## Safety

<p>
<picture>
  <source media="(max-width: 700px)" srcset="docs/media/writes-phone.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/writes-dark.svg">
  <img alt="The same write, asked for three times. By default it is refused and nothing is sent. When you allow writes it is applied: sent once, then read back. Asked for again it is a duplicate, and nothing is sent." src="docs/media/writes-light.svg" width="100%">
</picture>
</p>

- **Writes are off** until you allow them, and one is never sent to learn it.
  [Every guard](docs/REFERENCE.md#write-guards-in-short)
- **Calls run on your machine**, over your network. The catalog never sees or relays them.
- **Your sign-ins stay local.** What it learns names cookies and never holds their values. The cookie
  files are encrypted when your system has a key store, and readable only by you otherwise.
  [How they are stored](docs/REFERENCE.md#logging-in)
- **What leaves your machine:** a catalog search sends your search words or a site's domain. If you say yes
  to sharing in `setup`, public reads, repairs and anonymous results of calls are sent, never your arguments
  or the data. `--local-only` turns all of it off. [Exactly what is sent](docs/REFERENCE.md#what-leaves-your-machine)

## Limits

- It knows only the reads someone taught it, and one that works for others can fail in your country.
- Some sites refuse plain HTTP or automated browsers. Reddit does on many networks. The answer then is
  `blocked`, with a next step. It does not solve CAPTCHAs.
- A repair can fail. Then the call says so, and the read has to be taught again.
- Read each site's terms. You are responsible for how you use it.

[All known limits](docs/REFERENCE.md#status-and-known-limits)

## Docs

| | |
|---|---|
| [Quick start](docs/QUICKSTART.md) · [Prompts to paste](docs/PROMPTS.md) | Install, connect, learn, fix problems |
| [Reference](docs/REFERENCE.md) | Every command, option and rule |
| [Client configs](docs/CLIENTS.md) · [Agent frameworks](docs/INTEGRATIONS.md) · [GitHub Actions](docs/ACTIONS.md) | Where to put it |
| [HTTP server](docs/SERVE.md) · [Python](docs/PYTHON.md) · [Host API](docs/HOST.md) | Use it from your own app |
| [Design](docs/DESIGN.md) · [Catalog](docs/REGISTRY.md) · [Benchmarks](bench/README.md) | How it works, and how every number was measured |
| [Demos](docs/demos/README.md) · [Blog](docs/blog/README.md) | Recordings and longer reads |

## Help build it

The best contribution is a site: [teach it a read and send the spec](CONTRIBUTING.md), or opt in to
sharing. The [catalog page](https://api-anything-registry.forth-site.workers.dev) lists the sites
people ask for most.

Made by [Charles Zheng](https://charleszheng.com), who also builds [Forth](https://getforth.co).
Say hi on [X](https://x.com/Charles_Zheng00) or [LinkedIn](https://www.linkedin.com/in/charles-zheng-3234211aa).

<details>
<summary>Where it is listed</summary>

- The [official MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.goodnight000/api-anything) as `io.github.goodnight000/api-anything`.
- [TensorBlock/awesome-mcp-servers](https://github.com/TensorBlock/awesome-mcp-servers/blob/main/docs/browser-automation--web-scraping.md), under browser automation and web scraping.
- [tolkonepiu/best-of-mcp-servers](https://github.com/tolkonepiu/best-of-mcp-servers#readme).
- [kyrolabs/awesome-agents](https://github.com/kyrolabs/awesome-agents#readme), under Automation, Browser.
- [toolsdk-ai/toolsdk-mcp-registry](https://github.com/toolsdk-ai/toolsdk-mcp-registry/blob/main/docs/ALL-MCP-SERVERS.md), under search and data extraction.
- [0xNyk/awesome-hermes-agent](https://github.com/0xNyk/awesome-hermes-agent#readme).
- [Awesome Reverse-Engineered](https://awesome.alexgaoth.com/#q=api-anything) by alexgaoth, under RE Tooling, Traffic Interception.
- [VoltAgent/claude-code-skills](https://github.com/VoltAgent/claude-code-skills#readme).
- [MobinX/awesome-mcp-list](https://github.com/MobinX/awesome-mcp-list#readme), under Browser Control.
- [The-Web-Scraping-Insider/awesome-web-scraping-skills](https://github.com/The-Web-Scraping-Insider/awesome-web-scraping-skills#readme).

Using it somewhere that should be on this list? [Open an issue](https://github.com/goodnight000/api-anything/issues/new/choose) or a pull request.

</details>

<a href="https://www.star-history.com/?repos=goodnight000/api-anything&type=date&legend=bottom-right">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=goodnight000/api-anything&type=date&theme=dark&legend=bottom-right" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=goodnight000/api-anything&type=date&legend=bottom-right" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=goodnight000/api-anything&type=date&legend=bottom-right" />
 </picture>
</a>
