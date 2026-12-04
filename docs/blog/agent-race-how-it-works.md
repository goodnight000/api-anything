# 51.1 s vs 23.0 s: what changes when an agent replays a site's own request instead of driving a browser

When an agent needs something from a site that has no API, it usually gets a browser. That works. It is also slow, and every page snapshot goes into the model's context.

I have been working on a different route. Learn the request the site's own frontend makes, then replay it as plain HTTP and hand the agent JSON. The project is called API Anything. It is MIT licensed, and this post is about what it does, how it works, and what the benchmark in the repo does and does not show.

## The race

![Two agents given the same Google Flights question. The one driving a browser takes 51.1 s for five dates; the one using API Anything takes 23.0 s.](https://raw.githubusercontent.com/goodnight000/api-anything/main/docs/media/agent-race.gif)

Both agents are Claude Code with the same model, the same prompt and fresh state. The task: find the cheapest nonstop one-way flight from SFO to JFK for each departure date from Oct 20 to Oct 24. One agent has only a browser, through Playwright MCP on headless Chrome. The other has only API Anything's MCP server and its bundled `google-flights` operations.

In the recording, the browser agent finished in 51.1 s and cost $0.135. The agent with API Anything finished in 23.0 s and cost $0.150. Both got every date right.

Two things about that clip. It is one run, played at 3x speed, and it is not the median. Three races were recorded, and the browser agent took 88.7 s, 51.5 s and 51.1 s. The video uses the one closest to the benchmark median. And look at the cost: in this run API Anything was a little more expensive, not cheaper.

## The medians behind it

The benchmark that came first used five trials per task and setup, measured on Sep 28 on one Mac with `claude-opus-5-5`. Every answer was graded against a snapshot of Google's own flight list.

| Task | Setup | Correct | Time | Cost | Tokens to the model |
|---|---|---|---|---|---|
| 1 date | browser | 5/5 | 12.9 s | $0.166 | 46.7k |
| 1 date | API Anything | 5/5 | 8.4 s | $0.074 | 21.3k |
| 5 dates | browser | 5/5 | 41.6 s | $0.154 | 55.6k |
| 5 dates | API Anything | 5/5 | 21.1 s | $0.152 | 28.6k |

Medians. On one date the agent with API Anything was faster and cost 55% less. On five dates it was about twice as fast, read about half the tokens, and cost the same. The browser agent had written a single Playwright script that visited all five dates, while the other agent made ten small calls.

A second set, from Oct 31, covered Netflix and IKEA pages. API Anything had the lower median time on both: 9.6 s against 22.3 s for three episode titles, and 18.1 s against 31.4 s for five store addresses. The IKEA time ranges overlapped, and the cost ranges overlapped on both tasks, so I would not read that as a cost win.

All of this is one model, a few runs and public pages. It says nothing about logged-in sites, personalized feeds or the web in general. The full method, the raw trials and a long list of caveats are in [bench/README.md](https://github.com/goodnight000/api-anything/blob/main/bench/README.md).

## Where the time does not go

You might expect the savings to come from skipping page loads. On Google Flights they do not. Fetching the flight list took a median of 1.42 s with a script driving headless Chrome and 1.17 s with `api-anything call`, over ten runs each. Google Flights renders its results on the server, so the operation fetches the same page the browser loads.

What differs is what the agent has to read. The browser agent navigates, snapshots and parses. The other agent calls a tool and gets structured fields back. The benchmark note says it plainly: on this site the difference is structured JSON, not transport speed.

## How it learns a request

You give it a URL template and example values.

```sh
api-anything learn 'https://lobste.rs/domains/{domain}' \
  --args domain=github.com --args2 domain=arxiv.org --args3 domain=youtube.com
```

A headless browser loads the page with `github.com` and again with `arxiv.org`. The request whose contents changed with the value is the one that carries the parameter. It is stored byte for byte, with the changing part marked as a slot. Cookies become references to the local session, so the spec holds no cookie values. No LLM is involved in this step.

Then it checks its own work. It calls the new operation with the third value, `youtube.com`, which it never saw during learning. It also replays the request once with no cookies. The result reports both, for example `"holdout": {"ok": true, "tier": 1}` and `"cleanReplay": "ok"`.

## How it calls

Tier 1 sends the request with Node's `fetch`. That is plain HTTP, with no browser. If the site rejects that, tier 2 fetches from inside a browser page. As a last resort for a read, tier 3 runs the page and reads its response. Every result says which tier answered and carries a class, a retry hint and a suggested next call, so an agent can recover without guessing.

Requests to one site are paced about a second apart, and a site that says stop is left alone for a while.

## How it repairs

When a response stops fitting, it tries an updated operation from the shared catalog or re-learns the request from the page. A repaired operation is saved only if a replay succeeds.

One design rule in the repo: the matcher that finds the right request never includes a query ID or a hash, because those rotate, and a matcher that depends on them cannot heal.

## What it will not do

The README has a limits section. The short version:

- It only knows operations someone taught it. The bundled set is 114 sites and 323 reads, and they cover selected features, not whole sites.
- Calls run on your machine, with your network and sessions. The shared catalog stores specs. It never proxies a call.
- There is no CAPTCHA solving. A challenge that does not clear is reported as `blocked`. Reddit challenges plain HTTP from many networks, and the Nov 22 rerun reported it blocked every time.
- Writes are off unless you allow them, and no write operation is bundled.
- An operation that works for others can still fail for you, in another region or behind another network.

## Try it

One call needs Node 22.13 or newer and nothing else. No browser, account or key.

```sh
npx -y api-anything call hacker-news search query=sqlite --fields title,url --max-tier 1
```

To connect an agent:

```sh
npx -y api-anything setup
```

That covers Claude Code, Codex, Cursor, Claude Desktop, Gemini CLI and VS Code. In Claude Code you can also run `/plugin marketplace add goodnight000/api-anything`.

The code is at [github.com/goodnight000/api-anything](https://github.com/goodnight000/api-anything). If you have a site you wish your agent could read, or one where learning breaks, an issue with the URL is the most useful thing you can send.
