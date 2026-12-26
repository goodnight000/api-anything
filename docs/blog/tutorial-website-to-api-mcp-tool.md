# Turn a website into an API and an MCP tool in about ten minutes

Plenty of sites have the data you want and no API. This walkthrough takes one of them from "nothing" to "an agent can call it" using API Anything, an MIT-licensed CLI, library and MCP server. I ran every command below on Dec 3, 2026 with version 0.6.0 on Node 24. Where output is long I trimmed it or skipped some lines, and I changed nothing else.

You need Node 22.13 or newer. Step 4 also needs Google Chrome, or another Chromium browser. Steps 1 to 3 need no browser, account or API key.

## 1. Make one call

```sh
npx -y api-anything call hacker-news search query=sqlite --fields title,url --max-tier 1
```

```json
{"ok":true,"class":"ok","tier":1,"data":[
  {"title":"Hosting SQLite databases on GitHub Pages or any static file hoster",
   "url":"https://phiresky.github.io/blog/2021/hosting-sqlite-databases-on-github-pages/"},
  ...],"ms":802}
```

`tier: 1` means plain HTTP, with no browser. `--fields` keeps only the fields you name, which matters later when an agent is paying for every character it reads. `--max-tier 1` forbids the browser tiers. If a call fails, you get a class, a reason and a suggested next step, and the CLI exits nonzero.

Hacker News search is one of 114 sites and 323 read operations that ship with the package. `npx -y api-anything sites` lists them.

## 2. Connect your agent

```sh
npx -y api-anything setup
```

It lists the agents it finds and asks which to connect. It supports Claude Code, Codex, Cursor, Claude Desktop, Gemini CLI, OpenCode and VS Code, and `--agents hermes` for Hermes. Restart the agent afterwards.

If you would rather do it by hand, this is the Claude Code form:

```sh
claude mcp add --scope user api-anything -- npx -y api-anything mcp
```

Any other client takes the same server entry: `{"command":"npx","args":["-y","api-anything","mcp"]}`. `npx -y api-anything mcp --print-config` prints the right entry with absolute paths, which helps with apps like Cursor and Claude Desktop that start with a minimal PATH.

In Claude Code you can also install it as a plugin:

```text
/plugin marketplace add goodnight000/api-anything
/plugin install api-anything@api-anything
```

Setup also asks whether to help build the shared catalog. Until you answer yes, nothing is shared or reported, and `--local-only` turns the catalog off entirely.

## 3. Ask a question

Ask something like "What does Goodreads rate Piranesi?" The agent gets these tools: `find_sites`, `list_operations`, `call_operation`, `call_batch`, `get_result` and `learn_site`, among others. For this question it should call `find_sites`, then `call_operation`. If nobody has shared the site yet, it calls `learn_site`, which does what step 4 does by hand.

## 4. Teach it a site it has never seen

*As of December 24, 2026, this example no longer learns in one step. The same command works on its tag pages: `api-anything learn 'https://lobste.rs/t/{tag}' --args tag=python --args2 tag=rust --args3 tag=security`.*

Take Lobsters. Its domain pages list the stories for a domain, at `https://lobste.rs/domains/github.com`. There is no bundled spec for it, so this is a clean test. I used a fresh home directory and `API_ANYTHING_LOCAL_ONLY=1` so nothing touched the shared catalog.

```sh
api-anything learn 'https://lobste.rs/domains/{domain}' \
  --args domain=github.com --args2 domain=arxiv.org --args3 domain=youtube.com
```

The three values have jobs. `--args` is what you want answered now. `--args2` is a second example, so the learner can tell what changes. `--args3` is a holdout that it uses to check the result. The command loads the page in headless Chrome twice, finds the request that carried the value, and saves an operation. It took about ten seconds here.

The result, with the story list cut out:

```json
{
  "ok": true,
  "site": "lobste-rs",
  "op": "domains",
  "signature": "domains(domain) -> upvoterUrl, upvoter, url, title, aiToolingUrl, aiTooling, domainUrl, domain, bylineUrl, avatarImage, byline, cardUrl, card, byline2",
  "chosen": {
    "request": 1,
    "method": "GET",
    "url": "https://lobste.rs/domains/github.com",
    "type": "text/html",
    "carries": ["domain"],
    "recipe": { "html": { "items": "li.story", "fields": { "title": "a.u-url", "url": "a.u-url@href", "card": "a.u-author", "...": "..." } } },
    "auto": true
  },
  "proof": {
    "holdout": { "args": { "domain": "youtube.com" }, "ok": true, "class": "ok", "tier": 1 },
    "cleanReplay": "ok"
  }
}
```

Read the `chosen` block, because this is where learning can go wrong. This page is server-rendered HTML, so the operation reads `li.story` elements from it and not a JSON API. `carries: ["domain"]` says the value went into the request. `proof` says the operation worked for `youtube.com`, which it never saw, and that the request still worked with no cookies.

It also shows the rough edge. The field names come from the page's markup, so some are odd. `aiTooling` is the first story's tag, because that was the first tag on the page. The docs describe how to call `learn` again with the result's `captures` and a different `pickRequest` or recipe when the automatic pick is wrong or the names are bad. I did not re-run it for this example, so I can't say how much that helps on this particular page.

## 5. Call it with a new input

```sh
api-anything call lobste-rs domains domain=nature.com --fields title,url --max-tier 1
```

```json
{"ok":true,"class":"ok","tier":1,"data":[
  {"title":"Language models transmit behavioural traits through hidden signals in data",
   "url":"https://www.nature.com/articles/s41586-026-10319-8"},
  {"title":"Major AI conference flooded with peer reviews written fully by AI",
   "url":"https://www.nature.com/articles/d41586-025-03506-6"},
  ...]}
```

That was 25 stories in about 250 ms, over plain HTTP, for a domain the learner never loaded. The agent can do the same through `call_operation`, with no browser open.

## 6. Serve it over HTTP

MCP over stdio only works for clients that start a local process. For n8n, Make, Zapier, a script in any language or anything else with an HTTP client, run the server:

```sh
npx -y api-anything serve
```

```json
{"ok":true,"version":"0.6.0","url":"http://127.0.0.1:8787","mcp":"http://127.0.0.1:8787/mcp","openapi":"http://127.0.0.1:8787/openapi.json","tokenFile":"~/.api-anything/serve-token"}
```

Every request except the health check needs a bearer token. The first start writes one to the file named above.

```sh
TOKEN=$(cat ~/.api-anything/serve-token)
curl -s -X POST http://127.0.0.1:8787/v1/call/lobste-rs/domains \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"args":{"domain":"nature.com"},"view":{"fields":["title","url"]},"maxTier":1}'
```

It listens on loopback by default. The same server also speaks MCP over Streamable HTTP at `/mcp` and publishes an OpenAPI document at `/openapi.json`, which needs the token as well.

## When this will not work

I would rather you hear it here than find out in an hour.

- `learn` works from one page load per value. A site whose data only appears after clicks or typing needs the CLI's `capture` and `add` with steps, or an agent following the skill that is bundled in the repo.
- It learns reads. Writes are off unless you allow them.
- No CAPTCHA solving. Some sites challenge plain HTTP, and Reddit does from many networks. Those calls come back as `blocked`, not as a guess.
- Learned operations are only as good as their examples. Pick example values that really differ, and check the output against the page.
- Read the site's terms of service. How you use it is on you.

## What next

The sample call ran on a site that ships in the box, and the learn step ran on a site that does not, which is the whole idea. If you teach it something useful, you can opt in to sharing it with the catalog, and the repo's CONTRIBUTING file covers adding a bundled spec.

Repo: [github.com/goodnight000/api-anything](https://github.com/goodnight000/api-anything). I would like to hear which site you tried to learn first, and where it fell over.
