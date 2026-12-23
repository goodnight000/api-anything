<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/hero-dark.svg">
  <img alt="API Anything. Website data in one call, no API key. The address of a Google Maps search for ramen in Vancouver returns 20 places with their ratings and review counts." src="docs/media/hero-light.svg" width="100%">
</picture>

[![npm](https://img.shields.io/npm/v/api-anything?color=cb3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/api-anything)
[![npm downloads](https://img.shields.io/npm/dw/api-anything?color=cb3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/api-anything)
[![GitHub stars](https://img.shields.io/github/stars/goodnight000/api-anything?color=3987e5&logo=github)](https://github.com/goodnight000/api-anything/stargazers)
[![CI](https://github.com/goodnight000/api-anything/actions/workflows/ci.yml/badge.svg)](https://github.com/goodnight000/api-anything/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-3987e5)](LICENSE)

[Why not curl](#why-not-just-curl-the-page) · [What it does](#what-you-can-do-with-it) · [Connect your agent](#connect-your-agent) · [Sites](#sites-that-work-out-of-the-box) · [Teach it a site](#teach-it-a-new-site) · [Or a browser?](#compared-with-driving-a-browser) · [Safety](#safety) · [Docs](#docs) · [Website](https://apianything.sh)

</div>

API Anything learns the requests a website's own pages make, and lets your agent, your terminal or
your code call them. You get JSON back, usually without opening a browser. Over 120 sites work as
soon as you install it, and you can teach it more.

Try it. You need Node 22.13 or newer, and no account, API key or browser:

```sh
npx -y api-anything call 'https://www.google.com/maps/search/ramen+in+vancouver' --fields name,rating,reviews
```

```text
{"ok":true,"class":"ok","tier":1,"data":[
  {"name":"KINTON RAMEN ROBSON","rating":4.6,"reviews":2025},
  {"name":"Ramen Danbo Robson","rating":4.6,"reviews":5957},
  {"name":"Ichiya Japanese Ramen","rating":4.7,"reviews":578}, ...]}
```

`tier: 1` means plain HTTP, with no browser. If a call fails, the answer says why and what to do next.

## Why not just curl the page?

Because the page often doesn't have the answer in it. The browser asks for the data afterwards, and that
is the request API Anything learned. The same addresses on December 23, 2026, with `curl` sending
Chrome's user agent:

| | What `curl` gets | What this gets |
|---|---|---|
| Google Maps, ramen in Vancouver | 217 KB, and not one restaurant in it | 20 places with ratings, 3 KB |
| NASA's profile on X | 15 KB, an empty shell | bio, followers and post count, 1 KB |
| Google Flights, SFO to New York | 3.9 MB, with the prices inside scripts | flights with prices, 2 KB |
| YouTube, a search | 1.5 MB, with the videos inside scripts | 20 videos with view counts, 3 KB |

An agent that reads pages pays for every one of those kilobytes. Here it gets only the fields you name.

## What you can do with it

**Ask your agent things that live on websites.** [Connect it](#connect-your-agent), then ask:

> Find a ramen place in Vancouver with at least 4.7 stars, and the cheapest flight there from SFO on April 15.

It picks the calls itself, here `google-maps searchPlaces` and `google-flights search`, and answers from
their JSON.

**Turn a search into a spreadsheet.** The same 20 places as a CSV file:

```sh
npx -y api-anything call 'https://www.google.com/maps/search/ramen+in+vancouver' \
  --fields name,rating,reviews,website --out ramen.csv
```

**Watch a price.** Run this on a schedule. It remembers its last answer and reports only what is new,
gone or different:

```sh
npx -y api-anything call google-flights search origin=SFO destination=NYC date=2027-04-15 \
  --changes-only --watch april-trip
```

It works for posts too. This needs no X account:

```sh
npx -y api-anything call x listUserPosts screen_name=OpenAI --fields id,text --changes-only --watch openai
```

**Look up many things at once.** One JSON line in, one line out, in order, from different sites:

```sh
printf '%s\n' \
  '{"site":"x","op":"getUser","args":{"screen_name":"NASA"}}' \
  '{"site":"youtube","op":"search","args":{"q":"nasa launch"}}' |
  npx -y api-anything batch -
```

**Use it in your code.** The same calls, as a library:

```ts
import { call } from "api-anything";

const r = await call("google-maps", "searchPlaces", { query: "ramen in vancouver" });
if (r.ok) console.log(r.data); // [{ name: "KINTON RAMEN ROBSON", rating: 4.6, reviews: 2025, ... }, ...]
```

It can also write a [typed client](docs/REFERENCE.md) for a site, run as a
[local HTTP server](docs/SERVE.md) with REST and OpenAPI, and be called from [Python](docs/PYTHON.md).

## Connect your agent

```sh
npx -y api-anything setup
```

Pick your agent, restart it, and ask it something from the list below. Setup knows Claude Code, Codex,
Cursor, Claude Desktop, Gemini CLI and VS Code, and Hermes with `--agents hermes`. Add `--local-only`
to never contact the shared catalog.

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

## Sites that work out of the box

| | |
|---|---|
| **Travel** | Google Flights, KAYAK, Kiwi.com, Booking, Airbnb, Trip.com, FlixBus, Megabus, Google Maps, OpenStreetMap, Wikivoyage |
| **Shopping** | Amazon (US, Canada, India), Target, Costco, IKEA, Apple, Nike, Uniqlo, Ulta, Zalando, Vinted, Craigslist, Gumtree |
| **Food and groceries** | Allrecipes, BBC Good Food, Instacart, Aldi, Waitrose, McDonald's, Domino's (Australia), ChowNow |
| **Jobs** | Greenhouse, Lever, Ashby, Workable, Workday, SmartRecruiters, LinkedIn, Hays, HeadHunter |
| **For developers** | GitHub, npm, PyPI, crates.io, Docker Hub, Hugging Face, MDN, docs.rs, pkg.go.dev, Python docs, IETF and RFC Editor |
| **Research and facts** | arXiv, Wikipedia, Wikidata, ClinicalTrials.gov, CourtListener, Federal Register, Open Library, Internet Archive |
| **News and social** | Hacker News, Reddit, YouTube, TikTok, X, Bluesky, Mastodon, Instagram, BBC, The Guardian, CNN, NPR, Al Jazeera |
| **Films, music, books, games** | Netflix, Disney+, IMDb, Rotten Tomatoes, Metacritic, JustWatch, Spotify, MusicBrainz, Goodreads, Steam |
| **Sports, money, weather** | ESPN, Flashscore, Yahoo Finance, Nasdaq, TradingView, European Central Bank, National Weather Service, USGS earthquakes |

These are selected reads of each site, not everything it can do. A few need a browser or your sign-in.
[All bundled sites and what each one answers](docs/REFERENCE.md#bundled-sites) ·
[Search the shared catalog](https://api-anything-registry.forth-site.workers.dev), which has more

## Teach it a new site

Give it a page address with a blank in it and three values, two to learn from and one to check itself:

```sh
npx -y api-anything learn 'https://lobste.rs/domains/{domain}' \
  --args domain=github.com --args2 domain=arxiv.org --args3 domain=youtube.com
```

It opens the page in a Chromium browser on your machine, sees which request carries the values, and
saves that request with the blank in it. No language model is involved, and cookies are never saved in what
it learned. Your agent can do the same with the `learn_site` tool. When a site later changes, a failing
read is learned again and saved only if it then answers.

If you opt in to sharing, public reads you teach it can go to the shared catalog, where other people's
installs check them before they go live. [Learning, step by step](docs/QUICKSTART.md#learning-an-operation)

## Compared with driving a browser

A browser agent can use any page, so it is the more general tool. API Anything is for the reads you
repeat. It asks for the data the page would have asked for, and skips the page.

| | Agent driving a browser | Agent with API Anything |
|---|---|---|
| A site it has never seen | Works | Has to learn the read first, which takes two page loads |
| A read it knows | Opens the page, waits, reads it | One call, usually without a browser |
| What the agent reads | The page, or what it picks out of it | The fields it asked for |
| Clicking and typing its way through a site | Yes | Only the steps of something it has learned |
| Writes | Whatever the page allows | Off until you allow them, and never sent to learn them |

The same three questions, asked of Claude Code (Opus 5.6) with only a browser and then with only API
Anything, five times each on December 23, 2026:

| | Browser | API Anything |
|---|---|---|
| Google Maps: the 5 most reviewed of 20 ramen places | 18 s, 5 of 5 right | **5.6 s**, 5 of 5 right |
| Google Flights: the cheapest nonstop on each of 5 dates | 47 s, 4 of 5 right | **14 s**, 5 of 5 right |
| YouTube: the 3 most viewed videos of a search | 10 s, 5 of 5 right | 10 s, 5 of 5 right |

Times are medians. YouTube was no faster, and cost a little more ($0.06 against $0.04). Google often answered
the browser with "something went wrong", so its Flights runs took from 38 seconds to 10 minutes, where one was
stopped. [How this was measured](bench/README.md#december-23-an-agent-with-and-without-a-browser)

## Sites you are signed in to

`login` copies one site's cookies from the browser you name into a file on your machine, and never
asks for a password:

```sh
npx -y api-anything login linkedin.com
```

You can also [use the Chrome you have open](docs/REFERENCE.md#your-own-sign-ins-api_anything_cdp_sessionsuser)
with its own sign-ins. `api-anything sessions` shows what is stored and what has expired.

## Safety

- **Calls run on your machine**, over your network and with your sessions. The catalog never sees or
  relays them.
- **Your sign-ins stay local.** What it learns refers to cookies by name and never holds their values. The
  cookie files are encrypted when your system has a key store, and readable only by you otherwise.
- **Writes are off** until you allow them. A write is never sent to learn it, and a repeat of one the
  site accepted is refused. One is bundled, starring a GitHub repository.
- **What leaves your machine:** a catalog search sends your search words or a site's domain. Sharing is a
  question `setup` asks. With it on, public reads, repairs and anonymous results of calls are sent, never
  your arguments or the data. `--local-only` turns all of it off.

[Exactly what is sent](docs/REFERENCE.md#what-leaves-your-machine) ·
[How sign-ins are stored](docs/REFERENCE.md#logging-in) ·
[Every write guard](docs/REFERENCE.md#write-guards-in-short)

## Limits

- It knows only the reads someone taught it.
- Some sites refuse plain HTTP or automated browsers. Reddit does on many networks. The answer then is
  `blocked`, with a next step. It does not solve CAPTCHAs.
- A read that works for others can fail for you, for example in another country.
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
