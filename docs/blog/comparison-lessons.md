# Where a learned-request tool lost, tied and won against a browser agent

Benchmark posts for your own project are easy to write badly. This one is a list of what the numbers in the API Anything repo showed, including the places where the tool did worse than I wanted. The setup is the same throughout. A Claude Code agent with `claude-opus-5-5` gets the same prompt twice, once with only a browser through Playwright MCP, and once with only API Anything's MCP server. Runs alternate, state is fresh each time, and answers are graded against the site's own rendered page.

If you want the pitch first, the project learns the request a site's frontend makes, then replays it as plain HTTP and hands the agent JSON. The [other post in this series](https://github.com/goodnight000/api-anything/blob/main/docs/blog/agent-race-how-it-works.md) covers how. This one is about measuring it.

## Where it lost: the first run cost more

The first batch, on version 0.1.0, showed API Anything costing more on the five-date Google Flights task: a median of $0.209 against $0.139 for the browser agent.

The cause was boring. Tool results were verbose. Each flight carried Google's full stop tuples with airport names and cities, and every result repeated its field names in every item. The agent was paying to read padding.

Two changes fixed most of it:

- `search` and `top` return `via`, a list of stop airport codes, in place of the raw tuples, and drop `departureDate`, which always equals the requested date.
- MCP `call_operation` sends a list of records as `{columns, rows}`, so each field name appears once. On a real search result that cut the JSON from 3,247 to 1,517 characters.

After the fix every trial was run again. Five dates dropped from $0.209 to $0.152. The lesson I took: with agents, the size of a tool's answer is a feature of the tool. A fast call that returns three times too much text can lose to a slow one.

The first batch also was not graded for correctness. The truth snapshots were taken only before and after the batch, and a fare changed from $309 to $315 in between. So those numbers are kept in the repo as history, not as evidence.

## Where it tied: five dates, same cost

On the five-date task, after the fix, the medians are $0.152 for API Anything and $0.154 for the browser. A tie.

The reason is that the browser agent was clever. It wrote one Playwright script that visited all five dates, while the other agent made ten small calls. Both setups got more efficient in different ways. If you assume a browser agent clicks through pages one at a time, that assumption is out of date. The IKEA runs say the same: the browser agent used scripts and in-page `fetch` for some lookups, and it was not limited to clicking or reading page snapshots.

## Where the speedup was not a speedup

Two cases where I expected a win and did not get one, both from the rerun on Nov 22 on a Linux VM.

**Transport.** Getting the Google Flights list took a median of 1.42 s with a script driving headless Chrome, about 37 requests, and 1.17 s with `api-anything call`. That is close. Google Flights renders its results on the server, so the operation fetches the same page the browser loads. Whatever the agent saves there, it does not save in the network.

**Batching.** A five-read batch with one field requested per item went from 3,355 JSON characters to 60. That is a real reduction in what the model reads. Median wall time went from 3.68 s to 3.87 s. It is not a batch speedup, and the repo says so next to the number.

The repo keeps both numbers, and I am glad it does, because they stop me from over-claiming. A smaller answer is not a faster answer.

## Where it won, with caveats

On all four tasks, medians of five trials each, API Anything had the lower time. The Google Flights rows are from Sep 28 and the other two from Oct 31:

| Task | Browser | API Anything |
|---|---:|---:|
| Google Flights, 1 date | 12.9 s | 8.4 s |
| Google Flights, 5 dates | 41.6 s | 21.1 s |
| Netflix, 3 episodes | 22.3 s | 9.6 s |
| IKEA, 5 store addresses | 31.4 s | 18.1 s |

Every answer in all of these was correct, 5 of 5. Netflix's time ranges did not overlap. IKEA's did: one API trial took 34.1 s against a browser trial of 29.1 s. On IKEA, two browser trials also cost less than their API counterparts. The cost ranges overlap on both tasks, so I do not claim a general cost advantage. Tokens to the model were lower on Google Flights, about half, and close on Netflix and IKEA, 31.1k against 43.8k and 49.9k against 52.5k.

Other limits on these numbers, in the repo's words or close to them. It is one model and a few runs. These tasks read public HTML and say nothing about logged-in sites or arbitrary shopping searches. The Mac was shared with video rendering. The grading rules were frozen before the runs, and the graders read the rendered page in a separate signed-out Chrome. YouTube was dropped in preflight because two fresh searches shared only three of the top five videos, and Reddit showed a human challenge, and neither was scored with a weaker rule.

The 20 runs of the popular-sites benchmark cost $1.16 in model usage, so you can rerun them yourself.

## Lessons from the design that the benchmarks pushed

- **Tell rate limits from drift.** In a throttling fixture, the site answers the first request with HTTP 403 and the example probe with HTTP 429. The baseline called that drift, after eight requests to the site. Current main returns a `rate` answer with the site's `Retry-After` after two, without opening Chrome. A rate limit takes 14 ms to recognize now, down from 4.59 s.
- **Never key a matcher on a query ID.** Hashes and `queryId` values rotate. If the matcher that finds the right request includes one, the operation cannot heal. The matcher uses method, host and path, with GraphQL operation names, and nothing that rotates.
- **Heal only when something broke.** Always send the stored request first. A mandatory resolve step before every request is one more thing to fail, and the design notes record a case where a baked ID still worked after the resolve step died.
- **Store data, not code.** A learned operation is a request template with slots. One executor can heal any site. The cost is that it only works for what a template can express.
- **Stop sooner when a challenge does not clear.** Learning against an unresolved challenge used to take two browser runs, 36.0 s. It stops after one now, 18.0 s.

## When you should still use a browser

Use a browser agent when:

- the page needs clicks, typing or scrolling that you cannot express as a URL with a value in it, and you do not want to model it with `capture` and `add`;
- you need to do something on the site, not read it. Writes in API Anything are off by default and no write operation ships in the package;
- the site shows a challenge. API Anything reports `blocked`. It does not solve CAPTCHAs;
- it is a one-off. Learning an operation pays off when the same read happens again.

Use something that learns requests when the same read comes up repeatedly, the answer is data, and you would like the agent to receive fields instead of a page.

## How it differs from similar projects

The repo's own prior-art table says the following, and I'd check each project's README before relying on my summary.

| Project | The difference as the repo describes it |
|---|---|
| unbrowse | Learns routes passively from browsing, with inference on a closed server. API Anything is local and learns from known example values. |
| Integuru | An LLM picks the request and writes Python code for it. API Anything learns deterministically, with no LLM, and stores data instead of code. |
| reverse-api-engineer | A coding agent writes a per-site client. API Anything keeps credentials out of specs and heals at runtime. |
| mitmproxy2swagger | Turns proxy captures into OpenAPI docs with a human editing templates. API Anything replays and handles drift. |

## Reproduce it

Everything, including the raw trials, is in [bench/](https://github.com/goodnight000/api-anything/tree/main/bench). Rerunning the agent comparison needs a signed-in `claude` CLI and Chrome. The Nov 22 rerun's local benchmarks need only Node and Chrome, and they are under [bench/README.md](https://github.com/goodnight000/api-anything/blob/main/bench/README.md#november-22-rerun). If you get different numbers, I would like to see them. An issue with your results is welcome.

Repo: [github.com/goodnight000/api-anything](https://github.com/goodnight000/api-anything)
