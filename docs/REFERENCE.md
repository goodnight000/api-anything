# Reference

Details behind the [README](../README.md). The design and its reasons are in
[DESIGN.md](DESIGN.md); setup for agents is in [QUICKSTART.md](QUICKSTART.md).

- [The CLI and the library at a glance](#the-cli-and-the-library-at-a-glance)
- [Results you can act on](#results-you-can-act-on)
- [Creating an operation from captured traffic](#creating-an-operation-from-captured-traffic)
- [Replay, fallback and repair](#replay-fallback-and-repair)
- [Read batches and stdin](#read-batches-and-stdin)
- [Logging in](#logging-in)
- [Finding operations and checking health](#finding-operations-and-checking-health)
- [Result views and local continuation](#result-views-and-local-continuation), and [rows as csv, tsv or jsonl](#rows-as-csv-tsv-or-jsonl---format-and---out)
- [MCP server](#mcp-server)
- [Safety and terms of service](#safety-and-terms-of-service)
- [What leaves your machine](#what-leaves-your-machine)
- [Status and known limits](#status-and-known-limits)
- [Bundled sites](#bundled-sites)
- [Prior art](#prior-art)

## The CLI and the library at a glance

```sh
api-anything sites                                   # the sites you can call
api-anything ops goodreads                           # params, returns and caveats
api-anything call goodreads searchBooks q=piranesi   # JSON out; a failure exits nonzero
api-anything call https://arxiv.org/abs/2401.12345   # the read whose page this is
api-anything call google-flights search origin=SFO destination=NYC date=2026-12-01 --max-tier 1
api-anything call goodreads getBook bookId=50202953 --dry   # the request, credentials redacted
api-anything client goodreads --lang ts --out goodreads.ts  # typed reads that call through api-anything
```

`api-anything <command> --help` explains each command.

```ts
import { call } from "api-anything";

const r = await call("goodreads", "searchBooks", { q: "piranesi" });
if (r.ok) console.log(r.tier, r.data);
else console.log(r.class, r.reason, r.next, r.retry);

// a write needs allowWrites at every entry point
await call("my-site", "postComment", { text: "Ship it" }, { allowWrites: true });
```

`npm install api-anything`. [`examples/reading-list.mjs`](../examples/reading-list.mjs) builds a
five-book table from Goodreads with no model and no browser, and
[`examples/mentions.mjs`](../examples/mentions.mjs) searches five sites for a project's mentions at
once. Agent hosts that only call installed operations can use [`api-anything/host`](HOST.md): local
discovery, redacted approval plans and call-only execution without learning, cookie import or
registry traffic. Bun can import its TypeScript source without a build step.

## Results you can act on

Every call answers in fields, so an agent or a script can act without parsing prose.

| field | values | it tells you |
|---|---|---|
| `class` | `ok` `drift` `auth` `rate` `blocked` `input` `error` `refused` `duplicate` | what happened |
| `write` | `not_sent` `not_applied` `accepted` `applied` `may_have_applied` | what a write did |
| `retry` | `safe` `after_wait` `after_fix` `no` | whether to send it again; `retryAfterMs` says when |
| `nextCall` | `login` `relearn` `fix_args` `check_site` `allow_writes` ... | the one step to take next; over MCP, with the tool and its args |
| `nextPage`, `hasMore` | the site's own cursor | how to get the next page of a list |
| `total` | a number | how many the site counts in the whole list, when the op's spec says where (`paging.total`): `data` can be one page of it |
| `heal` | `{strategy, changes}` | how a call that repaired the op did it, and what changed in its request; `api-anything revert` undoes it |
| `wall` | `consent` | with `error`: the site sent the read to its cookie-consent page; `next` says how to answer it once |

`tier` says how the call went: 1 is one plain HTTP request, with no browser. A failure also says
why (`reason`) and what to do next (`next`).

### Why a call was slow or failed: `trace`

`call ... --trace`, `call(site, op, args, {trace: true})` and MCP `call_operation {..., trace: true}` add
`trace` to the result: one entry for each attempt the call made, in order, at most the last 20.

```json
[{"tier":1,"class":"blocked","status":403,"contentType":"text/html","reason":"Cloudflare challenge page (HTTP 403)","ms":84},
 {"tier":1,"step":"plain","class":"blocked","status":403,"contentType":"text/html","reason":"Cloudflare challenge page (HTTP 403)","ms":1020},
 {"tier":2,"class":"blocked","status":403,"contentType":"text/html","reason":"Cloudflare challenge page (HTTP 403)","ms":1490},
 {"tier":3,"class":"ok","status":200,"contentType":"application/json","ms":812,"page":"https://shop.example/search"}]
```

- `step` says why an attempt was made when it was not the first at its tier: `retry` (the same request
  again), `plain` (tier 1 without the browser's identity headers), `example` (the op's own example args, to
  tell wrong args from a changed site), `recovery` (after an `auth` answer, or the site's own page in
  place of a stale operation) or `heal` (a repaired version of the operation).
- `ms` includes the wait for the site's next send slot. `reason` is there for failures. `page` is where
  a tier 3 run ended.
- Values are redacted as they are in `reason`, and every address is cut to its origin and path.
- It is off by default, changes nothing the call does, and is kept in no log or kept answer. A call that
  sent nothing (refused args, a cool-down, a `--max-age` answer) has an empty `trace`. The page run of a
  heal and a write's readback are not in it.
- With `--out` it is in the summary line; with `--format` alone it is printed on stderr.
## Finding operations and checking health

`api-anything search <words | domain | url>` and MCP `find_sites {query}` search the registry and
this machine's specs. Extra words do not cancel a capability match: `vegetarian pasta recipes`
can find recipe search. Each site and op returns normalized `matched` and `unmatched` words.
An op's words come from its own summary, not a different op at that site. Partial matches are
suggestions, not guarantees for uncovered constraints. Try the existing capability with the user's
values, or broaden the query, before learning a new site. Check each match's `domain` first.
Unconfirmed registry sites still require a domain or URL query.

A site's `domain` is where its requests go, which is not always the domain people type. A spec's
`aliases` list the other registrable domains it is known by: the bundled `imdb` calls
media-imdb.com and lists `imdb.com`, so `search imdb.com` or a `https://www.imdb.com/...` URL finds
it, with `matched: ["imdb.com"]` and the match's `aliases`. A site on that domain itself ranks first.
An alias is a search key only: it gives the site's ops no host to call, and no cookie, login or session
of that domain (`login imdb.com` is not `imdb`'s session; `learn_site` will not save an imdb.com page
into `imdb`). The registry takes aliases from a maintainer only, never from an upload. `sites` and
`list_sites` show them.

A domain search that matches nothing may answer `related`: sites of another region, whose domain
differs from the asked one only in the public suffix (amazon.com, as `amazon`, for `amazon.in`). Each
says it does not cover the asked domain: they are other sites with other data, a hint to show the user,
never an operation to call for that domain. A site on a private suffix (`foo.github.io`) is related to
nothing.

Each search op, and each op in `pull <site>` output, separates evidence:

- `registry`: the registry version's `hash`, `status`, `confirmations`, `successRate` (0–1) and
  `lastOkAt`. Missing values say `"unknown"`; live with zero confirmations is not proof of success.
- `local`: the matching current op's last verify record, `status` (`pass`, `fail`, `inconclusive`,
  or `unknown`) and `at` when present. It includes no args or case results.

An installed copy keeps its params and descriptions without losing the registry's health. Health
describes the registry version, which may differ from the local one. An unreachable registry leaves
local matches with `registryError` and unknown registry health; a registry that rate-limited the
search adds `retryAfterMs`, the wait before searching again. No probes run, and no tier or latency
is inferred: the Worker does not store aggregates for them. The registry is sent plain words and
public domains only (see "What leaves your machine"): when part of the query was not sent, or the
registry was not asked because none of it could be, the answer has a `notSent` note saying so, and
its registry matches answer only what was sent. In local-only mode (`setup --local-only`,
or `API_ANYTHING_LOCAL_ONLY=1`) the registry is never asked: search answers from this machine's specs
with a `localOnly` note saying so, and `pull`, `publish` and a call of a site this machine lacks say
it is local-only and how to turn that off.

For words or a domain, `find_sites.nextCall` is a complete discovery call: `list_operations {sites}` for a match, so the
agent reads notes before calling, or `list_sites {}` when nothing matched. An interface-only match
has no next call. `learn_site` still needs a page template and examples supplied by the agent.

### From a pasted address

A page's address is often the whole question. `resolve` finds the operations on this machine whose
page it is, with the args it holds:

```sh
$ api-anything resolve https://arxiv.org/abs/2401.12345
{"ok":true,"candidates":[{"site":"arxiv","op":"getPaper","description":"Read a paper abstract page and its bibliographic metadata.",
 "args":{"id":"2401.12345"},"command":"api-anything call arxiv getPaper id=2401.12345"}],"next":"run its command"}

$ api-anything call https://arxiv.org/abs/2401.12345 --fields title
```

`call <url>` takes `call`'s flags, and `k=v` args that add to or replace those the address holds. It
calls the likeliest operation of that page, and the answer's `resolved` says which, with the commands of
the page's other operations in `also`. When none has the page, or operations of two sites do, it calls
nothing, prints `candidates` and exits 1. `resolve` sends nothing and lists them all, the likeliest first.

- An address is matched with each installed read's page template (`trigger.url`): the host, with or
  without `www.` and by the site's `aliases`; every literal path segment and query param; and the
  values, which must pass their params' own checks. `http`, `https` or no scheme, a trailing slash,
  other query params and the fragment make no difference (a hash route such as `#/invoices/7` is
  part of the page).
- Path segments at the end can be missing when their params have a default: `reddit.com/r/rust` is
  `reddit.listPosts`. A param takes several segments (`docs/Web/API/fetch`) when it is named `path`
  or its example holds a slash.
- A title that the address bar adds beside a numeric id does not count: `/book/show/35959740-circe`,
  `/app/504230/Celeste/` and `/app/spotify/id324684580` are the pages of those ids. One
  lower-case word (`/item/7/reviews`) is another page, and is not taken for a title.
- Several reads can share a page: a GitHub repository's is both `getRepo` and `getLanguages`. The likeliest is
  the one whose template says most of the address; then the one whose name the path says (`/release/...` is
  `getRelease` before `getReleaseTracks`, `/videos` is `listChannelVideos` before `getChannel`); then the one the
  spec lists first. Counts, filter lists and summaries come last. Writes are never among them.
- A read whose page does not hold a required arg (a search typed into a box) is not found this way.
- Over MCP, `find_context` and `find_sites` with an address as the query add the same `candidates`, at
  most 5, and a `nextCall` for `call_operation` when there is exactly one.
- The matching sends nothing. `find_sites` still asks the registry about the address's registrable
  domain, and nothing else of it. An arg that looks like a credential is shown as `[redacted]`, and the
  candidate's `redacted` names it.

In the library, `matchUrl(address, sites)` returns `{site, op, description, args}` for each:

```js
import { call, listSites, loadSite, matchUrl } from "api-anything";

const sites = listSites().map((name) => loadSite(name).site);
const [read] = matchUrl("https://arxiv.org/abs/2401.12345", sites);
if (read) console.log(await call(read.site, read.op, read.args));
```
### What `curl` gets from the same address

A page often doesn't hold its own answer: the browser asks for the data afterwards, and that request is
the one an operation sends. The same addresses on December 23, 2026, with `curl` sending Chrome's user
agent:

| | What `curl` gets | What a call answers |
|---|---|---|
| Google Maps, ramen in Vancouver | 217 KB, and not one restaurant in it | 20 places with ratings, 3 KB |
| NASA's profile on X | 15 KB, an empty shell | bio, followers and post count, 1 KB |
| Google Flights, SFO to New York | 3.9 MB, with the prices inside scripts | flights with prices, 2 KB |
| YouTube, a search | 1.5 MB, with the videos inside scripts | 20 videos with view counts, 3 KB |

## Creating an operation from captured traffic

Suppose you want Hacker News search as an operation. Start by seeing which requests the page makes:

```sh
$ api-anything capture "https://hn.algolia.com/?q=sqlite" --example q=sqlite
{"capture":"cmujqsybh","requests":38,"candidates":[
  {"id":21,"kind":"fetch","method":"POST","url":"https://uj5wyc0l7x-dsn.algolia.net/1/indexes/Item_dev/query?x-algolia-agent=...","status":200,"type":"application/json","carries":["q"],"size":61234},
  {"id":1,"kind":"document","method":"GET","url":"https://hn.algolia.com/?q=sqlite","status":200,"type":"text/html","size":2841}, ...]}
```

A candidate URL that carries one of the run's cookie or web-storage values (an
`?access_token=` some APIs take) shows it as the ref a spec would hold there, such as
`access_token=[cookie:auth]`, never the value; `learn_site`'s `chosen` and `alternatives` do the same.
`api-anything inspect <capture> <id>` shows a candidate's response, without a browser, and its
request's URL and body with the same refs (a value equal to one of its `--example` values stays as
it is). Then describe
how to make the page fire that request. Give two example values, so the learner can tell params
from nonces:

```sh
$ api-anything add hn-search search --trigger "https://hn.algolia.com/?q={query}" \
    --example query=sqlite --example2 query=postgres --match host=uj5wyc0l7x-dsn.algolia.net \
    --extract hits --pick "title,url,points,comments=num_comments"
{"ok":true,"site":"hn-search","op":"search","request":"POST https://uj5wyc0l7x-dsn.algolia.net/1/indexes/Item_dev/query",
 "params":["query:string"],"readOnly":true,"minTier":1,"match":{"host":"uj5wyc0l7x-dsn.algolia.net"},"extract":"hits",
 "preview":{"count":30,"first":{"title":"Hosting SQLite databases on GitHub Pages or any static file hoster","url":"https://phiresky.github.io/blog/2021/hosting-sqlite-databases-on-github-pages/","points":1812,"comments":244}},
 "warnings":[],"captures":["cmujqsybh","cmujqszcj"],"next":"api-anything call hn-search search query=..."}

$ api-anything call hn-search search query=duckdb
{"ok":true,"class":"ok","tier":1,"data":[{"title":"The DuckDB Local UI","url":"https://duckdb.org/2025/03/12/duckdb-ui.html","points":926,"comments":188}, ...],"ms":990}
```

The `add` and `call` output is real, from 2026-09-27, shortened; the `capture` listing shows its
shape (ids and sizes vary). `--pick`
accepts `name=path` to rename a field, `name=path~regex` to keep the part of a string the
regex's group 1 finds (`publicId=navigationUrl~/in/([^/?]+)`), and `[*]` in a path collects from every array item
(`sections[*].items` joins each section's items). `[$path]` is the key that the item's own path holds
(`publishedAt=time[$dist-tags.latest]`); items with none of the picked fields are dropped. If the preview is wrong, fix the recipe: re-run
`add <site> <op> --from <one of the captures>` with the recipe flags (`--extract`, `--pick`,
`--html`, `--embedded`). No browser is needed, and no `--example`: the operation's stored examples
are used, so its params stay. From a capture made with other values, pass those with `--example`.
For a server-rendered page, use
`--html '{"items":"<css>","fields":{...}}'`, or `--embedded '<regex>'` for JSON inside the page.
An `--html` recipe may add `"empty":"<css>"`, the element a page with no results shows instead of
the list (`p.SearchResults-emptyContentMessage` on pkg.go.dev): a call whose items match nothing
while that element is shown answers `data: []`.
`inspect` accepts the same recipe flags (`--extract`, `--pick`, `--html`, `--embedded`), so you can
try a recipe first: it exits non-zero when a path or selector finds nothing. An `--html` items
container that is on the page and empty, or the recipe's `empty` element shown on it, is a page
with no results: `data: []`, with a `note`.

In `capture`'s output, `pageStatus` is the page's own HTTP error when a request it loaded is
recommended all the same, and `blocked` is the bot challenge the site served.

`add` can also learn from a saved capture instead of running the trigger: `add <site> <op> --from
<capture> --pick-request <id> --example k=v`. A capture holds one run, so the second example needs a
second capture of the page, made with its values: `--from2 <capture2> --example2 k=v2`.

Traffic saved by a browser's own Network panel works too: `add <site> <op> --har <file>
--example k=v --pick-request <n>` reads a HAR 1.2 file with no browser. Request ids are the HAR's
entry order, and the trigger page is its document request, unless `--trigger` names another. A HAR
is one run: it has no second run for `--example2`, and a write in it was already sent, so `--write`
is refused. The same learning, credential checks and previews apply as for any `add`; cookies the
HAR carries become the site's session. A HAR is the browser's whole traffic record and can carry
cookies or tokens for other hosts: export only the requests to learn, and review it before sharing.

When the page looks up the value its data request needs (a product page at `/p/<slug>` asks
`/api/resolve?slug=` for the product's numeric id, then loads `/api/products/<id>/reviews`), `add`
with two examples learns the lookup with the op: each call sends the lookup first, with the same
session, and fills the id from its answer. Pick the data request (`--pick-request`, or a recipe
that names its answer) even though it carries no example value. The lookup is a GET on the same
host; one that fails is the call's answer and the op's own request is not sent (a write reports
`not_sent`). With one example, `add` says which value looks looked up and asks for `--example2`.

`add` does not save an op whose captured answer is a bot challenge, a sign-in page, a rate limit or
a server failure: log in (`api-anything login <site>`) or wait, then add again. When example 2 is
answered with example 1's data, the op is saved with a warning and marked `unproven`: the server may
not read those params at all (it goes by a cookie or the IP). Pick an example 2 that excludes
something example 1 returned, such as another place or a filter value one of its rows fails. When
example 2 changes more than one param of a read, `add` also sends one read per changed param
(example 1's args with only that value from example 2) and marks `unproven` only the params whose
read answered example 1's data again: a `page` the server ignores is caught beside a `q` it reads.

`--enum name=a,b,c` lists the values a param takes (the site's whole set, such as a picker's
options), and `--min name=n` / `--max name=n` bound a numeric one. A call with another value is
`input` and nothing is sent; `ops` and MCP `list_operations` show them. Set them on an existing op by
editing its spec. An op learned again keeps its params' allowed values and descriptions.

A list that pages takes `--paging`. Learn a cursor-paged list from the request that loads page 2
("Show more"), with the cursor as the example, and say where the answer gives the next cursor:

```sh
api-anything add goodreads getReviews --from <captureId> --pick-request <id> \
  --example workId=kca://work/... --example after=<page 2's cursor> \
  --extract data.getReviews.edges --paging after=data.getReviews.pageInfo.nextPageToken
```

The cursor param becomes optional, and its captured value is dropped. A call without it gets page 1,
with the cursor's slot emptied. Each call returns `nextPage`, the value to pass as `after` for the
next page, and `hasMore` (`false` when the site says it is the last page). `--paging page`, with no
path, marks numbered pages: the call says nothing about the next page, since a non-empty page is
also what the last one looks like. `verify` asks a paged op for the page after its example's and
fails it when that page holds only page 1's items again.

You rarely have to find the cursor yourself. Capture the page with steps that click "Show more"
(`capture <url> --steps '[{"action":"click","selector":"#more"}]'`): when it loads two pages of one
list, `capture` and `inspect <capture>` list them as `pages`, with the paging found and the `add`
flags that learn the list from page 2:

```json
"pages": [{"requests": [5, 6], "paging": {"param": "after", "next": "data.reviews.pageInfo.endCursor"},
  "flags": "--from c1 --pick-request 6 --example 'after=Y3Vy...' --paging 'after=data.reviews.pageInfo.endCursor'"}]
```

Add the list's other `--example` values to those flags. `add` from such a capture without `--paging`
warns that the request is one of two pages. The suggestion is never applied silently: two unrelated
requests can look like pages of a list.

When the answer also counts the whole list (`totalResults`, `numFound`), add its path to the op's `paging`
in the spec: `"paging": {"param": "page", "total": "totalResults"}`. Each call then returns it as `total`, a
number, beside that page's `data`. `path~regex` reads it out of a text.

When the answer gives the next page as a URL rather than a value (crates.io's
`meta.next_page: "?per_page=10&q=reqwest&page=2"`), read the value out of it with `path~regex`, as
`--pick` does: `--paging 'page=meta.next_page~[?&]page=([^&#]*)'` returns `nextPage: "2"`. `capture`
suggests this form when it finds the value inside such a string.

`learn` (and MCP `learn_site`) takes `--steps` and `--paging` too (`steps` and `paging` over MCP).
With steps that load page 2, a cursor-paged list that both of its runs page the same way is learned
with that paging: the result has `paging` (`auto: true`), `data` (page 1), `nextPage` and
`hasMore`. The cursor is the op's own param, never in `--args`. For numbered pages, put the page in
`--args`, `--args2` and `--args3` and pass `--paging page`.

An optional param nobody gives still goes out as `key=`, and some sites answer an empty value wrongly.
`"omit": true` on the param's slot, written by hand in the spec, leaves the whole query or form key out
instead: `{"param": "set_aside", "at": ["query:set_aside"], "omit": true}`.

A write can prove it landed. Name a read of the same site that shows it, filled from the write's
args:

```sh
api-anything readback todo addTodo listTodos --find "title={title}"
```

After the write is sent and answered 2xx (or may have run), the call runs that read once. When an
item's `title` equals the write's, `write` is `applied`. When it is not there yet, the write stays
`accepted`, and `reason` says so. The read is never a resend.

Record what a human confirmed on the site as checks, then let `verify` run them with the examples:

```sh
api-anything check hn-search search query=zzqqxxnothing --expect empty --purpose "no story matches"
api-anything verify hn-search
```

`--expect` is `result` (data), `empty` (the site's own no-results) or `input` (the args are
refused). `verify` reports each case as `pass`, `fail` or `inconclusive`: a challenge, a sign-in
page, the site's cookie-consent page, a rate limit or a server that failed or could not be reached
tests nothing. Check args are
shared with the spec, so use public values only.

`verify` is made for a job nobody watches:

```sh
api-anything verify hn-search goodreads        # several sites; none means every known site
api-anything verify --user                     # the user's own specs in ~/.api-anything/sites
api-anything verify --user --strict            # inconclusive, or a write not ready, exits 1 too
```

- Exit code: 0 when every counted case passed; 1 when a case failed or a site could not be
  verified; 2 when nothing failed and a case was inconclusive (the site, not the spec). `--strict`
  makes 2 into 1. A skipped op never sets the exit code.
- A read that drifted heals even while marked stale: verify is the explicit check. The stored
  template is still sent first.
- Each case's record keeps `since`, when it began answering its current outcome, and the output
  lists `newlyFailing`, `recovered` and `failingSince` (per `site/op`), so a nightly run tells new
  breakage from old.
- A read learned signed in is `skipped: needs login` without a call when no login is on record for
  the site. Log in, then verify again.
- A write is never sent. Its row is a `preflight`: `builds` (the template fills from the example and
  the session; a missing `session:` value says "needs a trigger run"), `learnedLoggedIn` against
  `loggedIn` now, its `readback`'s outcome in this run, `unconfirmed` (writes in the ledger that were
  sent and never confirmed landed), and `ok`. A preflight is not a case: without `--strict` it never
  sets the exit code, and it is no part of what `publish` reads.

## Replay, fallback and repair

Besides its request template, each operation stores two things:

- **trigger**: how to make the site's own frontend fire the request. This is a URL template,
  plus optional UI steps. A write's trigger may also hold `confirms`: the `confirm()` dialogs its
  learning accepted, each as a step index and a SHA-256 digest (no page text), which a tier-3 call
  accepts again when the page asks the same question, and `companions`: the other unsafe requests
  its learning saw the trigger send on the op's site, by stable identity, the only ones besides its
  own that a tier-3 call lets out.
- **match**: how to recognize that request in captured traffic by stable identity only
  (method, host, path with hash-like segments wildcarded, GraphQL operation name). It never
  uses a queryId or hash.

One routine, run the trigger, match the request, learn the template, does three jobs:

1. **Create.** `add` runs the trigger with your example values. It substitutes only those values
   and stores everything else verbatim, down to key order and the site's own percent-encoding.
   Cookies and auth headers become references to a local session store, so a spec file never
   holds a credential.
2. **Heal.** Every call sends the stored template first. The response is classified as ok,
   drift, auth, rate, blocked, input or error, and only drift triggers a heal. The heal tries:
   - **rescan**, with no browser: fetch the page and its scripts and find the new id next to
     its anchor;
   - **recapture**: run the trigger again with your current args and re-learn from it.

   A healed template is saved only after a replay succeeds. The call that healed says how and
   what changed in `heal`, one line per change to the request, with `{param}` and refs in place of
   values (the CLI prints it on stderr too):

   ```
   "healed":true,"heal":{"strategy":"rescan","changes":["path: /api/graphql/Aa1.../UserByName -> /api/graphql/Zz9.../UserByName"]}
   ```

   Each heal is logged to `~/.api-anything/heals.jsonl` with the op as it was. `api-anything heals
   [site]` lists the last 20 with their changes, and `api-anything revert <site> <op>` puts the op
   back as it was before its last heal. It refuses if the op changed after that heal (learned again
   or edited). Run it again to take back the heal before. A reverted op whose site really changed
   drifts and heals again on a later call, so learn it again with `add` if the heal was wrong.
   Two guards stop heal loops: a heal that produces an identical
   template is not drift (when the op's example args get no data either, the op is marked stale and its
   response recipe is what to learn again), and an op that drifts again within 10 minutes of a heal is marked
   stale for 30 minutes.
3. **Fallback.** For reads, the triggered browser run has already received the answer. When a
   template can't be replayed (for example, per-request signatures), that answer is returned only if the captured request matches the call’s arguments at their declared positions. Otherwise the call fails rather than returning another query’s data.

Transport tiers, cheapest first. The lowest tier that worked is remembered for each op.

| tier | transport | used when |
|---|---|---|
| 1 | Node `fetch` with a domain/path-scoped cookie jar | default |
| 2 | `fetch()` inside a real Chrome page on the site | tier 1 is `blocked` |
| 3 | run the trigger in Chrome and read the site's own response | per-request signatures, a failed heal (reads only) |

### Through an outbound proxy

New in 0.5.0. **0.4.0 and earlier ignore `API_ANYTHING_PROXY` and
`API_ANYTHING_NO_PROXY` and connect directly**, exposing your own IP. Check `api-anything --version`.

On a network that requires a proxy, or for `serve` behind an egress gateway, set:

```sh
export API_ANYTHING_PROXY=http://user:pass@proxy.internal:3128   # http:// or https://
export API_ANYTHING_NO_PROXY=intranet.example.com,*.corp.local,10.0.0.0/8  # optional; names, globs, IPs or CIDRs
```

Every tier goes through it: tier 1, the browser tiers, learning and `login --window`. Registry
traffic (`pull`, `search`, sharing) goes direct, and `HTTPS_PROXY`/`NO_PROXY` are not read, so a
proxy you set for other tools changes nothing here. Loopback always goes direct. A site served over
plain `http://` is refused through the proxy when the call would carry your session, since the
proxy could read its cookies; add the host to `API_ANYTHING_NO_PROXY` to call it directly. A proxy
does not get a call past a bot wall: a site that blocks you still answers `blocked`.

### In a browser you already run

Some sites challenge a browser that automation started. You can run the browser tiers (tiers 2 and
3, `add`, `capture`, `learn_site` and repairs) in a Chromium browser you started yourself, over its
DevTools port, instead of one api-anything launches. Start the browser with a profile of its own
(Chrome 136 and later ignore the port on your default profile), then point api-anything at it:

```sh
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --remote-debugging-port=9222 --user-data-dir="$HOME/.chrome-for-api-anything"
export API_ANYTHING_CDP=http://127.0.0.1:9222
```

A DevTools port is full control of that browser: any program on this machine can use it to read
and act on every site signed in there.

api-anything is a guest there. It opens its own window, a separate context of that browser, and
works only in it: your tabs, cookies and sign-ins in that browser are never read, navigated or
cleared, and when it goes idle it closes its own tabs and disconnects, leaving the browser running.
Its tabs carry the session `api-anything login` stored for your own specs, as api-anything's own
browser would; a spec you pulled from the catalog, a bare call, `capture` and `learn_site` get
none, even right after a call that carried it, and after `logout` no call carries the old sign-in.
Tier 1 is unchanged. Nothing about any
site's bot wall is promised or tested against a real site.

To get past a bot challenge or a cookie-consent page there, follow the call's `next`:
`api-anything login <site> --window` (MCP: the `login` tool with `mode: "window"`) opens the site in a
new window of the browser you are running, in api-anything's own context. Clear the challenge or
make your choice on the site's page, sign in if you want to, then close that window (or press Enter
in the terminal). What the site set there is kept for that site, as with api-anything's own window,
and the next calls in that browser carry it. A challenge you clear in your own tabs does not count:
they are a separate context. `capture` and `learn_site` start without the stored session in this
mode, so after the window, learn a walled page with `api-anything add <site> <op> --trigger <url>`,
as their `next` says. A spec you pulled from the catalog gets no stored cookies in this browser, so
the window cannot clear a wall for it here: its `next` asks you to unset `API_ANYTHING_CDP`, run
`api-anything login <site> --window` in api-anything's own browser, and call it with the variable
unset.

Attached mode refuses, with a reason and a `next`:

- an endpoint that is not this machine's loopback address (`127.0.0.1`, `[::1]`, `localhost`), or
  where no browser answers;
- what works on api-anything's own browser profile, which is not opened in this mode: putting
  imported cookies into it (`api-anything login <site>` still imports, into the stored session
  only), refreshing cookies from it on `auth`, and clearing it on `logout` (`logout` still
  removes the stored session, and says when api-anything's own profile kept the site's cookies;
  unset the variable and log out again to clear them);
- a second api-anything process of the same OS user while one is attached: it waits up to 15 s,
  then fails with a hint, as with the profile. Keep other automation off the port while
  api-anything uses it. The lock is kept in `~/.api-anything-locks` (your home directory as the OS
  records it, whatever `HOME`, `TMPDIR` or `API_ANYTHING_HOME` say), so every process of yours
  shares one lock per browser and another user's never gets in your way; a lock or directory there
  that cannot be used is refused with a `next`.

#### The Chrome you are running: `API_ANYTHING_CDP=chrome`

Chrome 144 and later can open a DevTools endpoint on the browser you already have open, your
default profile included. In Chrome, open `chrome://inspect/#remote-debugging` and turn on "Allow
remote debugging for this browser instance". Then:

```sh
export API_ANYTHING_CDP=chrome
```

api-anything reads the port Chrome wrote to `DevToolsActivePort` in its default user data
directory (`~/Library/Application Support/Google/Chrome`, `~/.config/google-chrome`,
`%LOCALAPPDATA%\Google\Chrome\User Data`) and connects to it on `127.0.0.1` only. Chrome asks you
to allow each new connection: choose Allow within 30 seconds. An MCP server disconnects after 3 s
idle, so calls further apart than that each ask again. When it cannot attach, the answer says
which step is missing: Chrome is not running, remote debugging is not turned on, the prompt was
declined (a tab of yours showing an alert or a confirm holds the connection too: answer it), or
the file could not be read (on macOS, allow your terminal to read Chrome's files in System
Settings > Privacy & Security). Only stable Chrome is looked for; for another browser or channel,
give its address. Against a real Chrome (159, macOS) only the first half has run: the endpoint was
found from the file, it answers no `/json/version`, and it holds the connection until the prompt
is answered; left unanswered, the call ended with the refusal above after 30 seconds. A signed-in
read after Allow has run only in the tests, which write the file themselves.

By itself this changes where the browser is, not whose sessions are used: api-anything is still a
guest, in a context of its own.

#### Your own sign-ins: `API_ANYTHING_CDP_SESSIONS=user`

```sh
export API_ANYTHING_CDP=chrome          # or a DevTools address
export API_ANYTHING_CDP_SESSIONS=user   # unset or "guest": a context of api-anything's own
```

With `user`, calls of your own specs and the bundled ones run in that browser's own context, in
tabs api-anything opens in the background and closes again: they use the sign-ins the browser
already holds. No `login`, no cookie import, no second sign-in, and the browser is the one the
site already let through. It needs `API_ANYTHING_CDP`; any other value is refused.

- **What runs there:** tier 2 and tier 3 of your own specs, `add`, `capture`, a repair's recapture.
  A spec you pulled from the catalog, `learn_site`, and an operation an agent learned over MCP
  never do: they keep api-anything's own context in that browser, signed out or with the stored
  session, exactly as without the setting.
- **Your tabs are yours.** api-anything opens tabs of its own and closes only those and the tabs
  they open. It does not navigate, focus or close a tab of yours, answers no dialog of yours, and
  never closes the browser. While it is attached, Chrome shows its automation banner.
- **Your cookies are not written or cleared.** Nothing is put into the browser by `login` or an
  import, nothing is cleared before a run, and `logout` leaves the browser alone: it removes the
  stored session and says the browser keeps its own sign-in (sign out there to end it). After a run,
  the cookies of that run's own site, and no other site's, are copied into the stored session, so
  the next call can go over plain HTTP.
- **Refused there, with a `next`:** learning a write (`add --write`, `capture --write`), a write
  that needs its page (tier 3), and a read whose steps click, fill or press. Their guard would be
  on api-anything's own tab only, and a page in your profile can reach past it (a tab it opens, a
  service worker, another tab of yours on the same site). Run those with
  `API_ANYTHING_CDP_SESSIONS` unset: api-anything's own context is guarded whole, and carries the
  stored session. Writes over plain HTTP or a page fetch (tiers 1 and 2) work as always, with
  `--allow-writes`.
- **Walls.** A bot challenge or a consent page is cleared where the call runs: open the site in a
  tab of your own in that browser and clear it, then run `api-anything login <site> --window`. In
  this mode that opens no window; it answers `opened: false` and ends the wait a blocked site was
  put on.
- One api-anything process at a time, as above.

### Through OpenCode Browse (`API_ANYTHING_BROWSE`)

For a machine where you are signed into a site in Chrome through
[OpenCode Browse](https://opencode.ai), and cannot or do not want to use a DevTools endpoint
(`API_ANYTHING_CDP`), api-anything can send tier-2 reads through Browse's own extension bridge:

```sh
export API_ANYTHING_BROWSE=1
# optional: the browse CLI to run (default: `browse` on PATH)
export API_ANYTHING_BROWSE_BIN=/path/to/browse
```

Nothing connects, pairs, discovers a browser or profile, or reads one for you: you install and pair
OpenCode Browse and its Chrome extension yourself (`browse pair`, then confirm with
`browse status --json`). If the CLI is missing or its extension is not connected, the call refuses
before sending anything and says which check or setup step is missing. Unset
`API_ANYTHING_BROWSE` (or set it to `0`, `false`, `no` or `off`) to disable the bridge; it is off by
default.

Only tier-2 page fetches of **your own** read-only operations use it: the site must be your own
spec (not `shared`/`publicOnly`), the op `readOnly` and not forced through a capture, trigger,
heal, dialog, page step, profile cookie read or `login --window`. Writes, catalog specs, ops an
agent learned over MCP, `add`, `capture`, `learn_site`, trigger runs and healing are refused before
anything is sent; no credential is shared with a spec someone else wrote. With
`API_ANYTHING_CDP` also set, these bridge-eligible own reads still use Browse, while its other
operations use the attached browser. Each bridge answer and `api-anything status` carry
`bridge: true`, so you can see when the bridge answered.

A bridge fetch keeps tier 2's rules: each redirect is checked before it is followed, a cleartext
address that would carry a session is refused, and pacing, the time limit, the response-size limit and
the event-stream bounds apply. Each call opens a background tab of its own and closes it when it ends,
also when it fails. The request goes to `browse` on stdin, so no header or body is on a command line,
and the answer comes back on stdout: neither is written to a file. If api-anything itself is killed
during a call, the tab stays until Browse closes it as idle (10 minutes by default).

What it does not do:

- Operations that answer a file are refused before anything is sent.
- A redirect to an address that carries something like a credential (`?token=...`) is not followed:
  Browse hides such an address, so the call fails and says so.

On Ubuntu and Debian `browse` may be the system's `xdg-open`. If the call says that the status did not
come back as JSON, set `API_ANYTHING_BROWSE_BIN` to the path of OpenCode's.

### Health: `api-anything status [site]`

An op can keep working and still be in trouble: an escalation to tier 3 is remembered for good, so
a read that took 4 ms can take 700 ms and a browser launch on every call while `ops` still says
nothing. `status` shows what this machine knows of each op, from local files only. It sends
nothing and needs no browser. Output is one line of JSON:

- per site, `cooling` `{class, until, reason}` while calls answer without sending;
- per op, `stale` `{until, reason}`, `tier` `{remembered, minTier}`, `lastHeal` `{at, strategy}`,
  `lastVerify` `{at, outcome, current}` (`current: false`: the op changed after that verify),
  `writes` (the ledger's writes of the last 24 h, counted by `accepted`, `applied`,
  `mayHaveApplied`, `notApplied` and `notSent`), and `calls`: for the last `24h` and `7d`, the
  count, the `ok` rate, the `tiers` that answered, `heals` and `medianMs`, and the `last` call's
  class;
- `degraded` on an op whose last 24 h ran mostly at a higher tier, or with an ok rate 20 points
  lower, than the 6 days before (3 calls in each window at least);
- `problems`, each `{site, op, problem, detail, next}`: `cooling`, `stale`, `escalated` (a read
  remembered above its own tier; `next` calls it once with `--max-tier` at that tier, and an
  answer there forgets the escalation. A call whose remembered tier fails also tries the op's own
  tier once by itself; the command spells a stored example only when every
  character of it is one no shell reads, and leaves `<param>` for you to fill otherwise), `degraded`, `failing` (the last call failed for a reason
  other than its args), `verify` (the last verify on this version failed), `write` (a write may
  have gone through), `plaintext` (a session file is stored unsealed because no key is available,
  a session or capture written before sealing is not sealed yet, or the key fails, such as a wrong
  `API_ANYTHING_KEY`), `settings` (`settings.json` cannot be read, so this install is local-only until
  it is fixed or replaced), `login` (the site's session has no browser sign-in on record while one
  for its host is saved under the host's name, from a login run before the site was added: `next`
  names the login that records it for the site), `session_expired` and `session_expiring` (the stored
  sign-in of a site whose operations need one has expired, or ends within 3 days; see
  [`sessions`](#stored-sign-ins-api-anything-sessions-site)), `review` (this install's upload of the op is held for
  review, served only to this install; the op's `review` gives its version and the causes by category,
  and `next` the step there is, most often none but waiting for a maintainer). `next` is phrased as a
  call's `next`;
- `storage`: whether session and capture files are sealed here, `{sealed: true, key}` with the key's
  source, or `{sealed: false, why, chosen}`. Finding out may create the key in the OS store, as the
  first save would.

With a site, every op is listed. Without one, only the sites with something on record here, and
only the ops with something to say: a passing verify alone is not listed. The call history comes
from `~/.api-anything/calls.jsonl`, one line per finished call: time, site, op, class, tier, ms,
whether it healed and what a write did. It holds no args, no data and no reason text, and is kept 30
days (`status` reads the last 7).

### Usage: `api-anything stats [--days n] [--card]`

Results go to your agent, so when API Anything works you never see it. `stats` totals what this
machine's calls did over the last 30 days (`--days 1` to `30`), from the same call log. It sends
nothing. Output is one line of JSON: `calls`, `okRate`, `sent` (calls that sent a request; a
cool-down's answer or refused args send none), `tiers` (tier 1 is plain HTTP), `plainHttp` (the
share of sent calls at tier 1), `sites`, `ops`, `topSites` (the 5 most called, each with its
`okRate`), `medianMs` of the sent calls, `heals` (calls that repaired a drifted request), `writes`,
and `window` `{days, since, until, firstCall}`.

`saved` is an estimate, and says so in its `assumption` field. Each ok call that sent a request
counts as 2.5 s of an agent driving a browser, less the call's own time, and a call slower than that
counts for nothing. The figure sits below what [the benchmark](../bench/README.md) measured. On
Google Flights (5 dates) the browser agent took 41.6 s and the API Anything agent took 21.1 s over 10
calls of about 1.2 s each, which is about 3.2 s of browser time per call. On Goodreads (5 books) the
times were 182.5 s and 30.5 s. That is one model on two sites, so `saved` is not a measurement of
your calls.

`--card` prints a few plain lines to paste into a post instead of the JSON:

```text
API Anything, last 30 days
1,240 calls to 9 sites, 97% ok, 92% over plain HTTP with no browser
median call 472 ms, 5 calls repaired after the site changed
about 38 min of browser-agent time saved (estimate: 2.5 s per ok call, less the call's own time)
top: goodreads 512, google-flights 301, reddit 188, youtube 120, hackernews 64
npx -y api-anything setup
github.com/goodnight000/api-anything
```

## Logging in

For sites that need an account, one command signs you in:

```sh
api-anything login linkedin.com
```

The target can be a site name (`linkedin`), a domain (`linkedin.com`, `www.linkedin.com`) or a URL.
(Calling through [`API_ANYTHING_PROXY`](#through-an-outbound-proxy)? Imported cookies came from your own
address, and some sites bind a session to it, so a proxied call may answer `auth`. `login <site> --window`
signs in through the proxy instead.)
By default this **imports** the site's cookies from your everyday browser — you are almost always
already signed in there, so there is no password to type and no 2FA or captcha to redo. It prints
the browser profile it used, with the profile's display name and Google account, and the cookie
*names* (never the values). Then LinkedIn operations just work:

```sh
api-anything call linkedin getCompany universalName=openai
api-anything call linkedin getProfile publicId=williamhgates
```

**The first import asks you.** An agent with a shell can run `login` too, so the first import of a
domain's cookies from a browser profile waits for a person: on a terminal it asks `Import
linkedin.com cookies from Chrome profile "Work" (me@example.com)? [y/N]` before it reads any cookie
value, and without a terminal it reads nothing and answers `ok: false` with a `next` to run
`api-anything login <site>` in a terminal or use `--window`. `--profile` does not skip the question.
Your yes is kept, in the site's session file, for that domain (its registrable domain:
`linkedin.com` covers `www.linkedin.com`) and that profile only. Importing that domain again from that
profile (`login` again, or the re-import after an `auth` call) asks nothing. Another profile, or
another domain, is a new choice and asks again, even under the same site name: an operation of the
site on another domain does not re-import that domain's cookies on its own. `logout` forgets the
approvals with the session. A session imported by an older version counts as approved for its
profile and the domain of the site's `baseUrl` only. `--window` and `--cookies` need no terminal.
For headless automation you set up yourself, `API_ANYTHING_ALLOW_IMPORT=github.com,linkedin.com`
pre-approves those domains.

The question is a safeguard against an agent importing a site's cookies by accident, or because a
page it read told it to. It is not a security boundary against an agent with unrestricted shell
access: such an agent can open a terminal of its own and answer `y`, or set
`API_ANYTHING_ALLOW_IMPORT`, and it can read your files anyway. The boundary is not giving an
agent you don't trust a shell.

**Several profiles signed in.** If more than one browser profile is signed in to the site (a work
and a personal profile, or someone else's account in your Chrome), `login` does not guess. It
answers `ok: false` with a `candidates` list, each with its profile, display name and email, and you
pick one:

```sh
api-anything login linkedin.com --profile "Chrome/Profile 1"
```

The choice is remembered: when a call later returns `class: "auth"`, api-anything re-imports from
that same profile once on its own before asking you to log in again. It retries the call only if the
re-import brought new login cookies. If they are the same ones, the site has ended that sign-in in
your browser too, so the call's `next` says where to sign in, for example `sign in to linkedin.com in
Chrome profile "Work"`, rather than sending you back to `login`, which would import them again. The same
cookies are not put into api-anything's own Chrome profile a second time within 10 minutes.

**What counts as signed in.** Many sites give every visitor a session cookie named like a login
(`laravel_session`, a Rails `_app_session`, `ci_session`). Before it imports or opens a window,
`login` fetches the site once with no cookies and records the names of the cookies it is given
(names only, in the session file). Those never count as a sign-in. The output says `loggedIn` and
`renewed`, plus a `warning` when the imported cookies show no sign-in or are the same login cookies
the session already had. If a site's real login cookie has an unusual name, list it in the spec's
`loginCookies`; that list always wins.

A write learned while signed in is checked before it is sent: if the session has no live login
cookie (expired or missing), api-anything re-imports first, and if there is still none the call
returns `class: "auth"` and sends nothing.

**Keychain: choose Allow, not Always Allow.** On macOS an import shows one Keychain prompt ("security
wants to use the … Safe Storage" key). That key decrypts every cookie the browser holds, and Always
Allow lets any process that runs `security` read it from then on without asking you again, which
makes an import nobody watched silent. With Allow, each import asks.

The imported session is the *same* one as your browser, so if the site logs it out, both
go — avoid heavy automated traffic on it. Other ways in:

- `--window` opens a visible Chrome window to sign in by hand (an independent session); with
  `API_ANYTHING_CDP` set, a new window of that browser ([A browser you already run](#in-a-browser-you-already-run)), and with
  `API_ANYTHING_CDP_SESSIONS=user` nothing, since you sign in in that browser yourself. Use it when
  the site asks for 2FA or a captcha, or when you don't want to share your browser's session. It is
  also the automatic fallback when nothing is importable. Finish signing in, 2FA included, then close
  the window or press Enter: it does not close itself, because some sites set their login cookie before
  the second factor is done. It counts as a sign-in only if a login cookie appeared or changed while
  it was open. Without one, the cookies your own choices set there (a cookie-consent answer, a
  cleared challenge) are kept for the site and `login` answers `ok: true`, `loggedIn: false`, with
  their names in `kept`, a `warning` and a `next`. Analytics, advertising and session-replay
  cookies of the vendors api-anything knows never count as a choice. A cookie api-anything does not
  know to be a tracker is kept, so this answer does not prove you chose anything. A kept cookie whose name api-anything cannot tell from a session cookie is said to maybe
  carry an account, and `next` says what to do either way: retry the call if you answered a consent
  page or cleared a challenge; if you signed in, list the session cookie's name in the spec's
  `loginCookies` and open the window again. With none of those either, it answers `ok: false`, says
  why, and keeps the session you had.
- `--accept-confirms`, with `--window`, is for a site that asks something with a browser `confirm()`
  before it signs you in ("Members only. Do you agree?"). The window answers its dialogs for you, and
  declines a `confirm()`, so such a site never signs you in. The terminal then says what was declined.
  With this flag the window accepts a `confirm()` the site itself shows, so use it only when you agree
  to what the site asks; the terminal says what was accepted. Still declined: one from another site,
  such as an identity provider's page or a frame inside the site's page; one from a page or frame with
  no address of its own (an `about:blank` popup, a `srcdoc` frame); any after five in ten seconds, as a
  page that asks "Try again?" of each failure would show; and every `prompt()`. In a tab you open
  yourself in that window, all are declined and the terminal does not say so. The flag needs a terminal
  with you at it. MCP's `login` tool has no such option: its `next` asks you to run the command there.
- `--cookies <file>` imports a `cookies.txt` (Netscape) or JSON export, for servers/CI with no browser.
- `api-anything logout <site|url>` takes what `login` takes and names the site it logged out. It
  deletes the stored session (it needs no key, so it also resets a sealed session whose key is lost),
  every saved capture (each is a copy of its run's cookies, so an `add --from <id>` or a `learn_site`
  from an older id then says `no capture`), and the site's cookies in api-anything's browser profile.
  When the profile could not be cleared, because another api-anything process holds it, no browser
  is found where you ran it, or the site's domain is not known (its spec cannot be read and its name
  is no domain), it answers `ok: false` with `profile: "kept"` and what to do: the profile may still
  hold the site's cookies. `profile: "cleared"` means the cookies and what the site's pages stored in
  the profile (localStorage, IndexedDB) for its domain's hosts and its spec's addresses.
  `profile: "cookies-cleared"` means the storage could not be cleared, and a browser run can read a
  token kept there back into a session. To remove everything, close every api-anything process and
  delete the `profile` folder in api-anything's home: its browser is then signed out of every site.
  A name that is no site, session or domain is an error.

**How the session is stored.** The session file (`~/.api-anything/sessions/<site>.json`),
captures and the answers kept for `--max-age` and `--changes` (`snapshots/`) or for `result` (`results/`) are sealed with AES-256-GCM, so a backup, a synced folder or a copied home does not carry
your logins. The key is made on first use and kept in the macOS Keychain (item `api-anything`,
created by `security`, so reading it shows no dialog), the Secret Service on Linux (`secret-tool`),
or DPAPI on Windows. On a machine with none of those, such as a container or CI, set
`API_ANYTHING_KEY` to a passphrase; it overrides the OS store. Keep the passphrase: without it the
sealed files cannot be read, and a wrong one is an error, not an empty session. Keep `key-salt.json`
too: if it goes missing while passphrase-sealed files exist, api-anything refuses to make a new one
and says to restore it. To start over, run `api-anything logout <site>` for each site, delete
the files in `captures/`, `snapshots/` and `results/`, and log in again.

A sealed file starts with the line `#api-anything-sealed`. api-anything 0.3.2 and earlier refuse such
a file as corrupt instead of reading it as an empty session, so going back to an older version does
not overwrite your sealed sessions (it cannot use them either).

On a machine with no key store at all, a home that has never sealed a file keeps 0600 plaintext JSON
as before: the CLI says so once on stderr, and `status` lists a `plaintext` problem for each such
session. Set `API_ANYTHING_PLAINTEXT=1` if that is your choice, to silence both. Any other key problem
is an error and nothing is written in plaintext: a locked or failing key store (on Linux, a session
bus that is set but refuses the connection counts as failing, not missing), any error with
`API_ANYTHING_KEY` set, or a missing key store in a home that has sealed files. The error's `next`
says what to fix; the next command asks the key store again. Files written before sealing still
read, and are sealed in place the first time a key is available; one that cannot be sealed yet (busy
or corrupt) is retried by the next run and listed by `status` as `plaintext` until then.

A trigger step never signs in: a `--steps` fill into a password or one-time-code field (the page's
`type=password`, or `autocomplete` `current-password`, `new-password`, `one-time-code`) fails the run
and saves nothing, since a step's value is stored in the spec. A hand-written step like that is
refused by `export`, `publish` and `pull`.

Chrome, Arc, Brave, Edge, Chromium and Firefox are supported on macOS and Linux (on Linux, not
cookies encrypted with the desktop keyring). On Windows, `login` opens a window.

**On an unauthorized call**, API Anything tries each of these at most once, retrying the call after
each one that changes something: re-import from the profile you chose; take cookies from its own
browser profile; for an op with session tokens, reload the page so the site issues fresh ones. A
write's own request is stopped during that reload, so only the retry sends it. When all of that fails,
the op's calls do not start the browser again for 10 minutes: each still sends the request, and
re-imports, and its `reason` says the browser was left alone and until when. A login, a re-import with
other cookies or an ok answer ends that at once. A repair that ended at a sign-in page or a challenge
is held the same way.

### Stored sign-ins: `api-anything sessions [site]`

`sessions` lists each stored session, so you can see which sign-ins are about to end before a call fails:

```json
{"ok":true,"sessions":[{"site":"linkedin","loggedIn":true,"source":"chrome:Profile 1","profile":"Chrome/Profile 1","signInCookies":["li_at"],"expiresAt":"2026-12-25T08:00:00.000Z","updatedAt":"2026-12-20T09:12:44.120Z","problem":"session_expiring","next":"to renew it before it ends, ask the user to sign in to the site in Chrome profile \"Work\" if it is signed out there, then run: api-anything login linkedin"}]}
```

- `source` is the browser and profile the cookies came from (`profile` is the same as `--profile` takes
  it), `window` or `file`. It is absent when no login is on record: a call can store the cookies a site
  gives every visitor.
- `signInCookies` holds names only. They are chosen as "What counts as signed in" says above. `missing`
  names those the spec's `loginCookies` lists that the session holds no live cookie of.
- `expiresAt` is when the earliest of them expires, absent when none of them has a date. A site can end a
  sign-in sooner than its cookie says.
- `problem` is `session_expired`, or `session_expiring` when the sign-in ends within 3 days, with the
  `next` that renews it. A site whose spec needs a sign-in also counts as expired when a login is on
  record and no sign-in cookie is left.
- A session file that cannot be opened, for example because its key store is not on this machine, is one
  entry with `error` and `next`.

It reads local files only and sends nothing. No cookie value, session value or page address is shown. It
changes nothing, except that the first run with a key finishes sealing older files, as every command
does. `site` takes what `login` takes; a site with no stored session is an error. `status` and the MCP
`site_status` report the same two problems for sites whose operations need a sign-in.
## Read batches and stdin

`call --json -` reads one args object from stdin (at most 4 MiB). Positional `k=v` arguments
override its keys:

```sh
printf '%s\n' '{"query":"sqlite"}' | api-anything call hacker-news search --json -
```

`batch` reads JSONL from stdin by default, from `-`, or from `--input <file>`. Each line is
`{id?, site, op, args?}`; `id` is a string or number, and omitted args mean `{}`. Sites must
already be installed: use `pull` first, or MCP `list_operations`.

```sh
printf '%s\n' \
  '{"id":"news","site":"hacker-news","op":"search","args":{"query":"sqlite"}}' \
  '{"id":"books","site":"goodreads","op":"searchBooks","args":{"q":"Circe"}}' |
  api-anything batch - --concurrency 2
```

- One JSONL result per line, in input order: `{id, site, op, ...callResult}`. Without an id the
  1-based line number is used. The normal `class`, `retry`, `next`, `nextCall`, `nextPage`,
  `hasMore` and `truncated` fields are kept. Args are not echoed.
- One site at a time by default; `--concurrency 1..4` runs that many together. Up to six plain-HTTP
  reads of a site you are not signed in to run side by side; every other site's items stay one at a time.
  Every call uses the normal per-site pacing and cool-downs. After a rate limit or block starts a cool-down, remaining
  valid reads of that site answer from it without sending; other sites continue.
- At most 200 lines and 4 MiB of input. `--limit 1..200` lowers the line cap. Oversized input
  fails before any call. Empty input emits nothing. A malformed or blank line gets its own
  `input` result without echoing its text; a final newline is not an extra line.
- Writes always answer `input`, `"writes are not batched"`, with `write: "not_sent"`.
  `--allow-writes` and `--force` are not batch flags. `--max-tier 1` keeps a batch browserless.
- Partial failures do not stop the batch. Exit 0 when all items are ok, otherwise 1.
  No retries of whole batches or automatic pagination.

The library exports `callReads(items, opts)`, an async iterable of the same ordered results:

```js
import { callReads, closeBrowser } from "api-anything";

try {
  for await (const result of callReads([
    { id: "news", site: "hacker-news", op: "search", args: { query: "sqlite" } },
  ], { concurrency: 2, maxItems: 20, maxTier: 1 })) {
    console.log(JSON.stringify(result));
  }
} finally {
  await closeBrowser();
}
```

`BatchItem`, `BatchOptions` and `BatchResult` are exported types. The array cap is 200;
`maxItems` can only lower it. Invalid bounds or an oversized array throw before sending; invalid
items fail individually. Options also accept `timeoutMs`, `fetchImpl` and `siteWidth` (how many signed-out
reads of one site run side by side: 1 by default, at most 6), but no write, force or pacing override. Breaking
iteration starts no more calls and waits for those already running to finish.

## Result views and local continuation

Output is capped at 20,000 JSON characters by default. Shape just this call's output, separately
from the site's params:

```sh
api-anything call <site> <op> q=example --fields 'id,name=details.title' --max-chars 4000
api-anything result <resultId> --offset 7 --fields 'id,name=details.title' --max-chars 4000
```

MCP: `call_operation {site, op, args, view: {fields: ["id", "name=details.title"], maxChars: 4000}}`.
Library: `call(site, op, args, {view: {fields: ["id"], maxChars: 4000}})`, then
`getResult(resultId, {offset: 7, fields: ["id"]})` from `api-anything`.
`fields` uses the stored pick's path syntax (including `name=path`, but not `path~regex`, which a
view refuses as `input`), per item; empty projections stay `{}` so indexes do not shift. Classification and the stored
extraction/pick happen first. A view cannot restore fields that recipe discarded.
`maxChars` must be an integer from 256 to 200,000 and caps `data`, not its envelope.

### Only the items you need: `where`, `sort`, `limit`

A long list costs its reader every item in it. Choose from it in the call instead:

```sh
api-anything call greenhouse listAllJobs company=figma \
  --where 'title~engineer' --where 'location~london' --sort -updatedAt --limit 20 --fields title,url
api-anything result <resultId> --where 'title~designer'   # the same answer again, with no request
```

MCP and the library take the same as data, in `view`:

```json
{"where": [{"field": "title", "op": "contains", "value": ["engineer", "developer"]},
           {"field": "price", "op": "lt", "value": 500}],
 "sort": "-price", "limit": 20, "fields": ["title", "price"]}
```

| `op` | `--where` | holds when |
|---|---|---|
| `contains`, `not_contains` | `title~engineer`, `title!~senior` | the text is in the value, or is not |
| `eq`, `ne` | `city=London`, `city!=London` | the value is the same, or is not |
| `lt`, `lte`, `gt`, `gte` | `price<500`, `price<=500`, `posted>2026-12-01`, `rating>=4.5` | the number or ISO date is before or after |
| `exists` | `salary`, `!salary` (`"value": false`) | the item has a value there, or has none |

- Every condition must hold. A list as `value` (`title~engineer|developer`; `\|` is a bar) means any of
  them. Quote a `--where` in the shell: `<`, `>`, `|`, `!` and `$` mean something there.
- `field` is a path into the item, as `--fields` takes: `location.name`, `teams[*].name` (any of the values).
  A list of paths means any of them: `["location", "offices[*].city"]`, on the CLI `'location|offices[*].city~london'`.
  `where` reads the whole item, so a field `--fields` leaves out can be used.
- Text ignores letter case. `$1,299.00`, `£415,000`, `20 €`, `4.8` and `12%` compare as numbers;
  `$100 - $200`, `1.2M`, `12,50` and `€1.299` (which two countries read as two numbers) are not guessed at.
  Dates are ISO (`2026-12-24`, `2026-12-24T09:00:00Z`); against a date with no time, days are compared.
- Over MCP and in the library, `eq` with a number finds `$1,299.00`; with text it compares text, so `"007"` is not `"7"`.
  On the CLI a plain number is a number.
- An item whose value is missing or cannot be compared matches nothing, `ne` and `not_contains` included.
- `sort` puts items with no value last. `limit` -5 is the last five in order, for a history that comes
  oldest first.
- The answer has `filtered`: `matched` of the `read` items, `shown` when `limit` left some out,
  `notCompared`, `unsorted`, and `pageOnly` when other pages of the list were not searched. `note` says it in
  a sentence. An export's summary has it too.
- A field no item has is `input` and names the fields there are; when it is one of several in a condition's
  `field` list, the others are searched and `filtered.noSuchField` names it. An object with exactly one list in it is
  filtered there (`filtered.list`); any other answer that is not a list is `input`. The answer is kept, so
  `result` with a corrected filter needs no request.
- `batch` takes `--where` and `--sort` for every line; a line's own `view` wins, key by key. Its `--limit`
  is still the number of lines, so an item's limit goes in its `view`.
- With `--changes`, what is compared is what the view leaves of both answers: an item that starts to match is
  added, and one that stops, or that `limit` pushes out, is removed.
- On a write they change nothing, and `warning` says so.
### The rest of a cut answer

A cut answer has `resultId`, `more` and `truncation`, independent of the site's `nextPage`/`hasMore`:
`truncation` gives the same cut as counts (`shownItems`/`totalItems` for a list, `shownChars`,
`totalChars` where measured, `capChars`, `resultId`), so a program need not read `truncated`'s
sentence.
MCP `get_result` takes `more` unchanged. CLI `result` takes its id and the corresponding
`--offset`, `--where`, `--sort`, `--limit`, `--fields`, `--max-chars`, and `--format` flags. It only reads the local kept answer,
with no site request or spec change. To reshape from the start, use just the id and new fields.
Normal offsets count items. An oversized single item or non-list answer instead returns
`more.format: "json"` with offset 0: `get_result` (`result --format json`) returns `encoding:
"json"` and `data` string fragments of the full projected answer's JSON. Concatenate those
fragments, then `JSON.parse`; do not append the initial shortened preview. Offsets then count
characters. Restart at offset 0 when changing the view in that mode.

The full extracted answer, before the call's view, is private local user data. At most 20 cut
or filtered answers, in files of at most 16 MiB together (about 12 MiB of answers when sealed; an answer over that alone is
not kept, and its cut answer says so), are kept in `API_ANYTHING_HOME/results/<resultId>.json` (default `~/.api-anything`), with 0600
permissions in a 0700 directory and sealed like the session when the home seals, for 15 minutes without renewal. Expired answers are removed
on the next successful call or result access; an expired or evicted id fails locally, never
reruns the call. Answers do not enter specs, logs, or reports. If retention fails, the cut
answer says it is unavailable instead of returning a continuation. An answer whose file cannot be
opened (sealed with a key you have since changed, or damaged) is gone like an expired one, and new answers
are kept as before.

### Rows as csv, tsv or jsonl: `--format` and `--out`

`call` and `result` can write an answer's rows for a spreadsheet, a database or a script:

```sh
api-anything call hacker-news search query=sqlite --fields title,url,points --out stories.csv
api-anything call hacker-news search query=sqlite --format jsonl | head -3
api-anything result <resultId> --out stories.tsv
```

- `--format csv|tsv|jsonl` prints the rows alone on stdout. `--out <file>` writes them to a file and
  prints one line of JSON: `{ok, class, path, format, rows, bytes, tier}`. Without `--format`, the
  file's ending says the format: `.csv`, `.tsv`, `.jsonl` or `.json`. A `.json` file holds the
  answer's `data` as it is.
- **Rows** are the answer's records: a list of objects, or the one list of objects inside the answer
  (`list` in the summary, or a note on stderr, names it; the fields beside it are not written). An object
  with no list in it is one row. Any other answer (a single value, a list of plain values, two lists)
  is refused as csv or tsv, exit 1. Name the list or the fields to keep with `--fields`, or use jsonl:
  it writes a list one item per line, and any other answer as one line.
- **Columns** are every key the rows have, in the order first seen, or `--fields` in the order given.
  A missing or null value is an empty cell. A nested value is compact JSON in its cell.
- csv follows RFC 4180: a comma between cells, CRLF line ends, and quotes around a cell that holds a
  comma, a quote or a line break. tsv uses tabs and LF line ends, with the same quoting. Both are UTF-8.
- **Cells that could run as formulas.** The text comes from websites, and a spreadsheet runs a cell
  that starts with `=`, `+`, `-` or `@`. In csv and tsv such a text cell, or column name, gets an
  apostrophe in front. Spaces before the sign, and its full-width form, count too. Numbers, and text
  that is a number such as `-12.50`, are left alone. jsonl and json are exact.
- **An export is complete.** The output cap does not apply, and `--max-chars` cuts nothing. When the
  site gave one page of a longer list, the summary has `nextPage` and `hasMore`; when an event stream
  was read up to a limit, it has `truncated`. Without `--out`, stderr says so.
- **A file that exists** is replaced only with `--overwrite`, and is checked before anything is sent. The
  file is written under a temporary name beside it, then renamed, with 0600 permissions.
- A failed call prints its usual JSON and exit code, and writes no file.
- Writes, `--dry`, `--changes`, `--changes-only`, `--watch` and `result --offset` are refused with an
  export. `result --format json` without `--out` reads JSON fragments, as above.
## MCP server

`api-anything mcp` serves [these tools](QUICKSTART.md#the-tools-an-agent-gets) over stdio. `call_operation`
also takes `maxTier` 1..3 and `trace`, as the CLI's `--max-tier` and `--trace`; `call_batch` takes
`concurrency` 1..4, and an item's `each: {param: [value, ...]}` is one read for many values, answered as one
list (at most 100 calls in all; `{ok, results}` in input order); `call_write_operation` takes `again` and `idempotencyKey`; `run_program` runs a whole job as one
program ([Programs](#programs)); `list_operations` with `{sites: [one], full: true}` (or `{site}`) gives that site as
JSON instead of a line per read, and with `prepare` builds a linked call without executing it. Of these tools, all but `call_write_operation`, `run_program` (its `save`
makes a file), `login` and `learn_site` are advertised read-only.

- `--sites goodreads,hacker-news` also serves each operation of those sites as a tool of its own,
  `<site>__<op>` (at most 40 characters, any other character as `_`), that takes the op's args
  directly. A write is one only with `--allow-writes`.
- A tool call still running after about 25 s answers `{ok: false, class: "pending", job}` and keeps
  running; `get_job {job}` returns its result, or pending again, and never runs it again. The same
  call while it runs joins it, so a second `login` for a site whose window is open returns that
  job. Jobs end when the server does; a finished one is kept 15 minutes. A sign-in window nobody
  closes is closed after 10 minutes.
- `login` asks and opens only a known site's own address or an https page on a public host, as
  `learn_site` loads only such a page: text a page returned may be steering the agent. A page on
  this machine or the local network is opened by you, in a terminal: `api-anything login <url> --window`.
- `call_batch` uses the same jobs mechanism: an identical running batch joins its job, and
  `get_job` returns `{ok, results}` when it finishes. A failed item's retry hint names
  `call_operation` for that item, never the entire batch. Each item's data uses the same compact
  table representation as a single call; its retry, paging and truncation fields stay intact.
- Each answer is JSON text, and the same object as `structuredContent`.
- `--print-config` prints how to add the server to Claude Code, Codex, Gemini CLI, VS Code, Cursor,
  Claude Desktop, OpenCode and Hermes, with absolute paths. With `--pin` it prints the npx form pinned to this
  version (`npx -y api-anything@<version> mcp`). Client timeouts and fixes
  for common problems are in [QUICKSTART.md](QUICKSTART.md#client-timeouts).
- `api-anything serve` serves the same tools over HTTP: MCP over Streamable HTTP at `/mcp`, JSON
  endpoints under `/v1` that answer as the library's `call()` does (data as records, plus a
  `nextRequest`), and an OpenAPI 3.1 document at `/openapi.json`. See
  [SERVE.md](SERVE.md).

### Programs

A job of more than one read is one `run_program` call. The agent writes the body of an async function:

```js
const packages = ["react", "request", "lodash"];
const looked = await each(packages, (name) => api["npm"].getPackage({ name }));
const failed = looked.filter((x) => x.error);
if (failed.length) console.log("no answer:", failed);
return looked
  .filter((x) => x.data?.deprecated)
  .map(({ data }) => ({ name: data.name, version: data.latestVersion, notice: data.deprecated }));
```

- `await api["site"].op({args})` is the operation's whole answer, and throws its reason when the read fails. A list
  also has `hasMore`, `nextPage` and `total` when the operation pages.
- `await each(values, fn)` runs `fn` for every value side by side: `[{value, data} or {value, error}]`.
- `await all(api["site"].op, {args}, maxPages)` follows an operation's pages (20 at most by default).
- `console.log` is returned as `log`. There is nothing else: no `fetch`, files, imports or timers.

The answer is `{ok, data, log?, healed?}`, or `{ok: false, reason}` with the line of the program that failed. With
`save: "jobs.csv"` (`.csv`, `.tsv`, `.json` or `.jsonl`) the returned rows go to a new file and the answer is
`{ok, saved, rows, first}`. The file goes to `--files-dir`, else to the folder the server was started in (never your
home folder), and never over a file that was already there.

Programs only read, at most 200 times, with the same pacing, sign-ins and cool-downs as `call_operation`. What a
signed-out read answered in the last 5 minutes is used again unless `fresh` is true. They run in a separate
JavaScript engine that cannot reach your files, network or environment.

#### Keeping a program

Ask the agent to keep a job you will want again (`run_program` with `keep: "london-jobs"`). From then on it runs
without an agent:

```sh
api-anything run london-jobs                          # the rows, as JSON
api-anything run london-jobs city=Paris --out jobs.csv
api-anything run london-jobs --new --out new-jobs.csv # only what no earlier --new run had
api-anything programs                                 # what is kept; programs <name> shows one, --remove deletes it
```

`k=v` (or `--json`) is the program's `input`, over what it was kept with; a value that is JSON is read as JSON.
`--new` keeps a record for each input, tells rows apart by all they hold or by one field (`--key url`), and writes no
file when nothing is new. A line of cron makes it weekly: `0 9 * * 1 api-anything run london-jobs --new --out
~/jobs.csv --overwrite`. An agent runs a kept program with `run_program {name, input?}`.

### Portable operation descriptions and links

`api-anything ops goodreads getBook --schema` prints `{site, op, description?, readOnly, params, output, links?}`.
`params` is JSON Schema, identical to MCP's `inputSchema`. `output.cardinality` is `list`, `one`
or `unknown`; `output.fields` maps names to `{type?, source}`. A type is `declared` by a recipe
(HTML text stays a string, `all:` stays an array, a pick regex returns a string), `observed` in
the stored learned shape, or `unknown` without evidence. These are hints, not an output
validator: absent fields stay absent, no numbers are parsed from text, and a stripped response
shape cannot establish a type. Goodreads `getBook` is a list even when it has just one item.
Neither discovery surface calls the site.

An operation's optional `links` records how one of its result fields supplies another op's arg:
`{from: "url", to: {op: "getRecipe", arg: "slug"}, transform: "lastPathSegment"}`.
The URL's final non-empty pathname segment is used, without its query/fragment and without
percent-decoding. Alternatively `path~regex` uses the same path/group-1 semantics as `--pick`,
relative to the source field; `~regex` applies to the source string itself (Rotten Tomatoes
`searchMovies` links `url` to `getMovie.slug` with `~/m/([^/?#]+)`). When the op's recipe names
its fields (a pick or an HTML recipe), `from` must start with one of them. The bundled
Goodreads, BBC Good Food, Rotten Tomatoes and LinkedIn specs declare their chains this way.

Choose an item, then ask MCP to prepare (not execute) a link:

```json
{"site":"bbcgoodfood","prepare":{"op":"search","link":0,"item":{"url":"https://www.bbcgoodfood.com/recipes/beef-bourguignon"}}}
```

Pass that to `list_operations`; its `nextCall` names `call_operation` and contains
`{site:"bbcgoodfood", op:"getRecipe", args:{slug:"beef-bourguignon"}}`.
`link` is a zero-based index from the listed op's `links`. The site must already be installed;
preparing does not pull it. Additional target params go in `prepare.args`; defaults are filled,
but required params without a value fail instead of borrowing examples. MCP preparation only
offers reads. It never selects among results or runs any request.

The library exports `describeOperation(siteSpec, op)`, `prepareLink(siteSpec, sourceOp, item,
link, extraArgs?)`, and registry reads `search` and `pull`:

```ts
import { describeOperation, loadSite, prepareLink } from "api-anything";
const site = loadSite("bbcgoodfood")!.site;
const description = describeOperation(site, "search");
const next = prepareLink(site, "search", selectedItem, description.links![0]!);
// next is {site, op, args}; executing it remains a separate, permission-checked call.
```

Links survive whole-site export, healing, relearning and adopting the registry's version of an op. Single-operation registry uploads
omit them, because their targets are not part of that upload.

### Typed TypeScript clients

`api-anything client <site> --lang ts [--out <file>]` writes a TypeScript module for the site's read
operations: one typed async function per op, an `Args` interface with required/optional fields,
enums as string-literal unions, and a result type from the op's output hints. Each function calls
`call()` from `api-anything`, so the tier ladder, healing, sessions and failure classes still apply;
the module omits saved examples, site notes and request templates, and the command refuses to emit
it if a live credential is found. Writes are left out and the wrappers cannot opt into them.
Results use the spec's hints where available; passing `view.fields` to project fields makes
`data` unknown. Healing that leaves the read contracts unchanged does not change the module.
With `--out` the command prints one JSON line naming the file and the number of reads; without it,
the module goes to stdout.

```ts
import { getBook } from "./goodreads.js";
const r = await getBook({ bookId: "50202953" }, { maxTier: 1 });
if (r.ok) console.log(r.data?.map((book) => book.title));
```

The generated file imports the `api-anything` package, so install it in the project that uses the
module. The Python client has its own typed generator (`python -m api_anything gen`); see
[PYTHON.md](PYTHON.md#typed-clients).

## Safety and terms of service

- api-anything automates your own browser session on your own accounts. It is meant for things you
  could do by hand, at human pace. Requests to one site are spaced about 1 s apart (1 to 1.3 s, at
  random), at every tier and across processes: separate CLI runs and agents in parallel queue up for
  the same slot. The first 20 plain-HTTP reads in a row go at once when you are not signed in to the
  site; the ones after make up for it. A site's spec may state another number (`pace.burst`: 100 for npm's
  registry, none for a site known to be strict). `--min-interval <duration>` sets the interval for one call or batch, subject to
  the spec's pacing floor. A trigger run is a page load, which may fire many requests of the page's own.
- When a site answers a rate limit, api-anything leaves it alone for its Retry-After (at most 30
  minutes), or 3 minutes without one; after a block at every tier, or a 451, for 10 minutes. Calls
  meanwhile answer `rate` or `blocked` at once with nothing sent, and `retryAfterMs` counts down.
  `api-anything login <site>` ends the wait. `api-anything call ... --force` sends that one call
  anyway: when it succeeds the wait ends; when the site limits or blocks it again, the wait starts
  over from that answer.
- **Writes** (posting, sending, buying) are learned by intercepting the request and aborting it
  in the browser, so learning never performs them. Without `--write`, `add` and `capture` stop a
  POST, PUT, PATCH or DELETE the steps send (a GraphQL query, or the request `--match` pins, passes):
  one on the page's own site fails the add before its second run, so a forgotten `--write` places no
  order. The failure says to add an action again with `--write`, which never sends it, and offers a
  `--match` pin only for a request that changes nothing (a search sent as POST): a pinned request is
  sent for real on each learning run and saved as a read, so never pin an order. A tier-3 write call lets out only the op's own request, once, and the other unsafe requests
  its learning saw the trigger send (`trigger.companions`); any other is stopped, and the reason
  names it (a redesign whose button now deletes the account deletes nothing). Card payment is left to
  you: api-anything does not learn card fields, which sit in the payment provider's iframe. Calling a write needs `--allow-writes` on the
  CLI, the MCP server (whose `call_write_operation` sends it; `call_operation` never does), or the library. A write is sent once and is retried only when the
  server certainly did not run it (a 400, 401, 403 or 404 answered to the write itself, not after
  a redirect). Timeouts and 5xx errors are reported,
  not retried. The result's `write` says what happened (`not_sent`, `not_applied`, `accepted`,
  `may_have_applied`), and `retry` says whether to send it again (`no` for one accepted or that may
  have gone through). The same write with the same args within 10 minutes of one that was accepted
  or may have gone through is refused (`class: "duplicate"`), unless the caller passes `--again`
  (MCP `again`, library `again`). `--idempotency-key <k>`, passed on the first call, makes a repeat
  return that call's record instead of sending; a key added only to a retry of a keyless call is
  still that call's `duplicate`. A UUID the site's page makes for each request (an idempotency key)
  is learned as a `gen` slot: each call sends a new one, the same on its own retries, and the same
  for every call with one `--idempotency-key`. A result that says to check the site names the page. The record (`~/.api-anything/writes.json`, kept 24 hours) holds the
  site, the op, the time, the outcome and an HMAC of the args under a random local key, never the args.
- A failure's `reason` quotes the site's answer, and `next` can name values too: both have every
  live cookie and session value replaced by `[redacted]` (as stored, URL-encoded, JSON- or
  HTML-escaped, or base64), including what is left of one the 160-character quote cut short. So do
  stale marks and the heal log. `data`, the answer you asked for, is not redacted.
- **Native dialogs** in the browser: leaving a page ("unsaved changes") is accepted, since leaving
  sends nothing; alerts and prompts are dismissed; a `confirm()` is dismissed during reads. While a
  write is learned its request is intercepted, so its confirm is accepted and recorded as a digest
  of the page's origin, the step and the question with your example values abstracted. A tier-3
  write call accepts a confirm only when it matches that record with the call's own values; any
  other is dismissed, and the call's reason says so. A call whose trigger fired no matching request
  says why the browser stopped waiting: whether the page went quiet or the time ran out, the page's
  address without its query, its HTTP status, the requests still open and the dialogs it showed.
- Credentials stay in `~/.api-anything` (directories 0700, files 0600), and session files and
  captures are sealed (see "How the session is stored" under Logging in). Specs hold references
  such as `cookie:ct0`, never values. Captures (`~/.api-anything/captures`, kept for `inspect` and
  `add --from`) hold full responses and the run's cookie values, so only the newest 20 are kept and
  none past 24 hours; an older one is refused with a `next` to capture again. `api-anything export` strips your example values, and it
  refuses to write a spec that contains any live cookie or session value from your machine.
- api-anything does not solve CAPTCHAs or impersonate TLS fingerprints. It runs its own Chrome
  profile; `api-anything login <site>` copies only that site's cookies from your everyday browser
  (or signs in through a window), and only when you run it.
- Many sites' terms restrict automated access. Read them. You are responsible for how you use
  this tool.

### File uploads

A write can carry a file. Its spec has a `file` param and a `multipart:<field>` slot; the bytes always
come from the caller, never from the spec.

```sh
api-anything call photos create title=holiday --file photo=@/home/me/cat.png \
  --allow-writes --files-dir /home/me
```

- `--files-dir <dir>` (or `API_ANYTHING_FILES_DIR`) is required for `--file`, and there is no
  default. The file's real path must stay inside that directory; a symlink cannot escape it.
- One `--file name=@path` per file param. The file is read once, at most 16 MiB, and the param's
  `accept` and `maxBytes` are checked before anything is sent. With `--dry`, a file is not read.
- File params exist on local writes only. A shared spec cannot carry one, a file param cannot have a
  default or example, and a read cannot carry one.
- File writes run at tier 1 or 2, are sent once and never follow a redirect. The duplicate check
  includes the file's digest, size and type; the bytes stay in memory and are not logged.
- For an operation with exactly one file param, pass an inline `FileInput` as the top-level `file`
  in MCP's `call_write_operation` or the REST write body, not inside `args`. MCP clients must
  declare `io.modelcontextprotocol/files`. The object has `id`, `mimeType`, `size` in bytes,
  and base64 `data` (with optional `name` and SHA-256 `digest`). The decoded limit is 512 KiB
  or the op's `maxBytes`, whichever is lower. A path is never accepted.

### Reads that answer a file

A read can answer a PDF, an image or another file. Learn it with `--response-file`, then name the
directory its files go to:

```sh
api-anything add docs getAttachment --trigger "https://docs.example.com/view?file={file}" \
  --example file=report-2025 --example2 file=report-2026 --response-file
api-anything call docs getAttachment file=report-2025 --files-dir ~/Downloads
```

```json
{"ok":true,"class":"ok","tier":1,"data":{"name":"report-2025.pdf","type":"application/pdf","bytes":48213,"sha256":"9f2c...","path":"/home/me/Downloads/report-2025.pdf"},"ms":412}
```

- `data` is always the metadata, never the bytes. Without `--files-dir` (or `API_ANYTHING_FILES_DIR`)
  the call is still ok: there is no `path`, and `next` says how to get the file.
- `mcp` and `serve` take `--files-dir <dir>` when they start. No tool or endpoint takes a directory, so
  an agent cannot choose where files go. `batch` takes the flag too. In the library, pass `filesDir`, or
  `fileBytes: true` to get the bytes back as the result's `fileBytes`.
- The directory must exist. The file's name comes from the site, reduced to one plain name; a name
  already taken gets a number (`report-2025-2.pdf`), and no file is ever overwritten. Files are readable
  by you only (0600).
- `--response-file` learns the request that was answered with a file and carries the example values.
  Choose another with `--pick-request`. When the site redirects to a temporary address, the request
  before the redirect is learned.
- In the spec, `response` is `{"format": "file"}`, with optional `accept` (the types that are the file,
  such as `["application/pdf", "image/*"]`; without it, anything but HTML and JSON) and `maxBytes`. The
  cap on any body still holds (32 MiB; `API_ANYTHING_MAX_BODY_BYTES` raises it to at most 256 MiB).
- A sign-in page, a challenge or an error page in place of the file fails the call as for any read, and
  nothing is written.
- These reads run at tiers 1 and 2 only, and cannot be shared: `publish` refuses one, and a pulled spec
  that has one is refused.

### Write guards, in short

- Nothing is sent without `--allow-writes` (MCP: `call_write_operation`, library: `allowWrites`).
- Learning a write intercepts and aborts the request, so learning never performs it. Learning a read
  stops any POST, PUT, PATCH or DELETE its clicks send, so a forgotten `--write` places no order.
- When the browser sends a write, only the requests its learning saw go out: a redesigned button
  that now deletes the account is stopped, and the result names it.
- Card payment stays with you: api-anything doesn't learn card fields.
- A write is sent once. It is retried only when the server certainly didn't run it (400, 401, 403, 404).
- The same write within 10 minutes is refused as `duplicate`, unless you pass `--again`.
  `--idempotency-key` on the first call makes a repeat return that call's record.
- A key the page makes per request (`Idempotency-Key: crypto.randomUUID()`) is made fresh for each call, not replayed.
- `accepted` is a 2xx. Only a `readback` that finds the new item makes it `applied`.

[Recording: a write refused without `--allow-writes`, applied once, then refused as a duplicate](demos/README.md#5-a-write-refused-by-default-sent-once-never-twice),
against the local test site the suite uses. One write operation is bundled, GitHub's `starRepo`: it
was learned from intercepted, aborted requests, then sent once for real and read back as `applied`.

## What leaves your machine

Calls run on your machine, your network and your sessions. The catalog stores specs and counts
reports; it never proxies your calls. Its requests to a site are the "try it" endpoint for a few
public operations ([REGISTRY.md](REGISTRY.md)), which a visitor runs from the catalog's page, and one
replay with no cookies of an uploaded read that arrived without one (at most 3 tries).

Whether sharing is on or off, a search goes to the catalog: the words your agent passes to
`find_sites`, and the name of a shared site it calls before this machine has it. Only plain words
(letters and digits, a hyphen or an apostrophe inside) go as typed. Anything else in a search is read as
an address: one on a public domain goes as its registrable domain only, with no path, query, user name
or token, and the rest is not sent at all: an IP address, `localhost:3000`, an internal name such as
`jira.corp.internal`, a file path, and also a dotted word that is no public domain, such as `node.js`.
The answer's `notSent` says when that happened. A single word is sent even when it is a host's name
on your network (`intranet`), since nothing tells it from a word, and an internal name under a real
public suffix (`db.prod`, `wiki.dev`) goes as that domain. This machine's own specs are still searched
with the whole query. The catalog keeps no search words. Local-only mode (`api-anything setup --local-only`, or `API_ANYTHING_LOCAL_ONLY=1`)
stops every registry request, searches included; searches then cover this machine only and say so.
With sharing on:

- **Operations learned from public pages.** Shared automatically only when it is a read, it was
  learned signed out, and the replay with no cookies answered (with the data, or with a bot wall
  such as Anubis or Cloudflare, which each caller's browser passes on its own). Its stored example
  is the agent's second value and its check is the third, never the value you asked for. An op you
  made with `add` gets that replay when it is shared (`publish --yes`): one request to the site with
  its stored examples and none of your cookies, at the site's pace and budget.
- **An operation that needed your login**, or one that may hold something of yours (an email
  address, an id, a value typed into the page), goes only after you say yes, or once 3 installs on
  3 networks learned exactly the same thing.
- **Reports.** After a call: which version ran, the outcome, the transport tier and the time. No
  arguments and no data. Each is signed by your install's anonymous key.
- **Three counts.** How many times a write was called with `allowWrites`, how many times one was
  refused for want of it, and how many times `learn_site` refused a request that is no read. A name
  and a number: no site, no operation, no arguments, and the catalog keeps no key beside them.
- **Background checks, only with verification on too.** Verification is a separate question, asked
  after a yes to sharing and defaulting to no (`setup --verify` or `--no-verify`). With it on, an idle
  MCP server calls a few new operations a day (at most 20) with their published examples, from your
  network over plain HTTP with no cookies, only to https addresses on public hosts.
- **Repairs.** When a call heals a public operation that drifted, the repaired version is shared.

With sharing off (`api-anything setup --no-share --share-only`), or before you answered, nothing is
shared or reported, and the catalog still works for reads. [How the catalog works](REGISTRY.md)

### What the gate checks

- Cookies and tokens are references in an operation (`cookie:name`), never their values, and a spec
  holding a live credential is refused before it is saved.
- `publish` previews exactly what each upload sends, every host the op sends to, and anything that
  may be yours, such as an email or an account id. Nothing is sent until `--yes`.
- It refuses a spec holding a live cookie or session value, a provider API key, an op whose recorded
  checks fail, and an op marked `unproven`. The catalog runs the same rules again on every upload.
- The scan is partial: a short, numeric or plain-looking credential can get past it. `--strict-scan`
  on `export` or `publish` also warns of those leaves (a copy of a live value under 6 characters, a
  number or too-plain text under a credential-like name, text beside a param there), naming the
  place and a length, never the value. It refuses nothing; with `publish --yes` each op's outcome
  carries its reports as `borderline`. It cannot see a credential split across leaves or behind more
  than three layers of encoding. The rules: [DESIGN.md](DESIGN.md), "It does not prove a spec holds
  no credential".
- A pulled spec is someone else's. A session value goes only back to the host it came from, an
  unconfirmed candidate runs with none of your cookies, and its writes still need `--allow-writes`.

### Sharing by hand

```sh
api-anything search book ratings        # or goodreads.com, or a page's URL
api-anything pull goodreads             # checked against the shared rules first
api-anything check hn-demo links domain=arxiv.org --expect result  # confirmed on the site
api-anything verify hn-demo                                         # pass, fail or inconclusive
api-anything publish hn-demo                                        # preview only
api-anything publish hn-demo --strict-scan                          # and warn of borderline values
api-anything publish hn-demo --yes                                  # upload, signed by this install
```

The preview sends nothing to the site; its `cleanReplay` says per op whether the replay with no cookies
is on record, cannot run (a write, an op that needs the browser, a required param with no example) or
will run with `--yes`. An upload the catalog holds for review is served only to you until a maintainer
approves it: each op's outcome has a `reason` with every cause in words, `held` (each cause and its
category), and a `next`. The one cause you can fix is a missing example (`add` it again with
`--example`, then publish); otherwise `next` says there is nothing to do but wait, since publishing the
same op again changes nothing. `status` shows it as a `review` problem, as the catalog answered when you
published: it asks the catalog nothing, so its `next` says to publish the op again to see whether a
maintainer has decided since (the answer to the same version sent again is its status now).

Your agent does the first two on its own: `find_sites` searches the catalog, and calling a site this
machine doesn't have fetches it, reads only. A new operation is a candidate until installs other than
its uploader report it working from different networks; then it is served as live. A live one is
replaced only when 3 or more networks see it fail. Operations that write, that needed a login, or
that send to another site's host wait for a maintainer, and are never promoted by reports. A site's
own MCP server or OpenAPI document shows up in search beside the operations agents learned for it.

## Status and known limits

This is an early release for developers and agents. It ships 1,008 read operations and one write
operation across 200 sites ([the list](#bundled-sites)). Those operations cover selected features, not the entire sites. LinkedIn messaging and
posting are not bundled. The engine's write handling is tested against a local fixture, not
against every site's real write endpoints. Treat `write: "accepted"` as taken, not done: give the
op a `readback`, so a call can say `applied`, or check the site before treating delivery as confirmed.

Site specs are executable request/interaction instructions. Install specs from sources you trust
and review their destinations and write declarations. A `readOnly` declaration is not a sandbox
for a malicious spec, and website text is data, not instructions for the agent.

The offline suite covers the learning, healing, tier and write paths against a local fixture site.
Individual real sites vary. The bundled operations are checked daily by a scheduled run
([verify-live.yml](../.github/workflows/verify-live.yml)), logged out from GitHub's runner, and an
operation that fails two runs in a row, and does not pass from a home connection either, is listed in
one tracking issue.

In short:

- `learn_site` learns from one page load per value, from a URL template. A site whose data appears
  only after clicks or typing, or only on in-app navigation, needs the CLI's `capture` and `add`
  with `--steps` or `--soft-from`. It learns reads only. Over MCP it loads only https pages on
  public hosts and learns only requests to such addresses, and an operation it saved goes only to
  them afterwards, redirects included; a page on this machine or the local network is learned by
  you, with `api-anything learn` or `add`. It saves into a site only when the page is on that
  site's domain (an alias is not: it is a search key, never a host the site's ops call), and replaces
  an operation only by learning its own page again.
- A shared operation is someone else's work. Candidates are served marked as such until other
  installs confirm them, and an operation that worked for others can still fail for you (a
  different region, a block on your network).
- Repair can fail. The call then says what failed and what to do next.
- `verify` proves an op only as far as its examples and checks go: a few cases a human confirmed,
  not a test suite.

Known limits in detail:

- An arg a site derives from another request is substituted only when an earlier GET of the same
  page load, on the same host and carrying the example values, answers it as JSON, and two examples
  show it follow. A value the page computes, reads from HTML, or looks up with a POST, on another
  host or with a stored session value, is not: model the lookup as its own op, or rely on tier 3.
  A page-2 cursor is passed back as an arg with `--paging`. Otherwise `add` refuses an example
  value that the chosen request does not carry.
- Example values need at least 3 characters and must appear in the request (multi-word values
  are fine; they are matched decoded, so `mcp server` finds `mcp%20server`).
- An op extracts one value from one request. Data in two places of one page takes two ops.
- An answer that arrives as server-sent events (`text/event-stream`, from an `EventSource` or a
  `fetch`) is learned, called at every tier and healed like JSON: its body reads as a list of
  `{event, id, data}` (`data` parsed when it is a JSON object or array, else text), so a recipe
  reaches in with `[*]` (`--extract '[*].data.items'`). The answer's content type decides: a
  `text/event-stream` answer is always read as a stream (one that ended with no events is `[]`), an
  answer of any other type never is. Each read of a stream stops when it ends,
  after 3 s with no event (heartbeat comments do not count), after 10 s, or past 32 MiB
  (`API_ANYTHING_MAX_BODY_BYTES` sets that cap in bytes, up to 256 MiB, for a host that would rather
  hold less). A stream cut
  that way answers with what arrived, `ok` when the recipe found data there, and `truncated` says
  which bound stopped it ("the event stream was still open after 10 s, so it was read no further");
  `inspect` shows a captured one's as `cut`. A cut stream whose recipe found nothing yet is `error`,
  not drift, and so is a stream that sends an `error` event. A streamed POST is judged as any POST:
  learning stops it unless it is `--write` or pinned with `--match`. WebSocket messages are not
  answers: an operation whose data arrives over a WebSocket cannot be learned. This was checked
  against a local fixture only, not against a real site's stream.
- `--html` returns text as it is in the page. `@href` and `@src` are links, so a relative value
  is resolved against the page's `<base href>` or else the final URL the answer came from, and
  returned absolute; the other attributes (`@title`, `@id`, ...) and plain text stay as they are.
- `--html` and `--outline` read only what the page shows: `<script>`, `<style>`, `<noscript>` and
  `<template>` are dropped, and so is every element with the `hidden` attribute (not
  `hidden="until-found"`) or an inline `display:none`/`visibility:hidden`, with all it holds.
  `aria-hidden="true"` stays: it hides from screen readers, not from the eye. Hiding done by a
  stylesheet (an `sr-only` class, off-screen positioning) is not seen, so such text still comes back.
- "Not found" is detected by replaying the op's example args, so a spec without examples reports
  missing data as `drift`. An empty result is `ok` with `[]` when the page shows it structurally:
  an empty JSON list at the extract path, or, for `--html`, an items selector written as
  `"<container> <item>"` whose container is on the page with no item-tag element in it, or the
  recipe's `empty` element shown on the page. A no-results page that drops the list and shows a
  message instead needs `empty`; without it the call is `input` ("selector matched nothing", since
  the example args still answer), and an `--expect empty` check fails with a reason that says so.
  A message the site shows for another reason too (an error it styles the same way) reads as `[]`. A list
  that `--pick` empties (no item has a picked field), or `--html` items with none of their fields
  found, is missing data, not `[]`: the site may have renamed them. So is a picked field the op
  learned with a type (not `null`) that no item carries now, or none with that type: when the
  example args' answer still has it, the call is `ok` and its `reason` names the field; otherwise a
  heal is tried, and if it cannot bring the field back the call is `drift` naming it, with a `next`
  to re-add with a new `--pick`. A field learned `null` or absent, missing from some items of the
  learned list, or present in some items of a list now, is optional. A field that keeps its type and changes its meaning (cents instead of units)
  is not detected.
- A write's 2xx is `ok` unless its answer says it was refused: an error field that holds an error
  (`userErrors`, `error: "..."`), `ok`/`success` false, an error word as the root `status`, a body
  status of 400 or more, GraphQL errors with null or no data, or the form page answering with its
  errors. A redirect back to the form that shows an error, or to an address naming one, is
  `error`, because the write may or may not have run. A site that answers a failure with an
  unmarked 200 still reads as `ok`. None of these verdicts sends the write again.
- A read redirected to the site's cookie-consent page (Google's `consent.google.com` for a caller in
  the EU), signed in or not, JSON, html or embedded, at any tier, is `error` with `wall: "consent"`,
  not drift: it is not healed, not marked stale, and starts no cool-down. For a read learned signed
  out of your own spec, `next` asks you to run `api-anything login <site> --window` (when the read's
  own page is another page of the site, `login '<url>' --site <site>`, with the call's args, so the
  wall is met and cleared there), make the choice
  on the site's page there and close the window: the cookies whose value you changed after the page
  loaded are kept for that site alone (a consent cookie every visitor is given "pending" included;
  never one the site gives anew on every load), and later calls of your own spec send them at every
  tier, in api-anything's own browser and attached alike. A spec pulled from the catalog, while
  attached, is told to use api-anything's own browser instead. A call that sends no stored cookie at
  all (a pulled operation the registry has not confirmed, or a non-GET operation of a spec an agent
  pulled) is told that no window helps and what does. A write that may have run is told to check the
  site first, whatever page it met; its own page is never opened in the window, since its UI may send
  the write. For a signed-in read it names the page to finish in your
  browser before `api-anything login <site>`. `learn_site`, `add`, `capture` and a heal say the same
  instead of finding no request. For a page no site has yet, the hint names the page and the name
  the learning will use, `api-anything login '<url>' --site <name> --window` (MCP: `login` with
  `site` and `url`), so what the window keeps is stored where that learning reads it. api-anything never answers a consent question for you (no automatic
  "reject all") and sets no site's consent cookie itself. Only a real redirect to another page of the
  same site is recognised (its address names a consent step, or the page asks the question and holds
  the address to go back to); a consent overlay served at the page's own address still reads as
  drift. From a network that gets the wall, a learned operation's clean replay (no cookies) answers
  the wall, which says nothing of the operation: it goes up with its clean replay skipped, for the
  registry's own replay to settle, and the share's outcome says why. This was checked against a local fixture
  only, not against a real site's consent page.
- A signed-in read redirected to a terms or "verify it's you" page of the same site is `error`. Its
  `next` names the page, which the user finishes in the browser before running
  `api-anything login <site>`. It is not healed and not marked stale.
- A param may declare a `pattern` (a regex the whole value must match) and a `hint`, an `enum` of
  the values it takes, and a `min`/`max`; a call whose arg fails one is `input`, and nothing is sent.
- Two examples that the site answers with the same data mark the op `unproven`, which may be a
  false alarm (two places with the same stores). `publish` refuses it until a re-add with a better
  example 2, or until `verify` sees two passing cases that differ only in those params answer
  differently. When example 2 changes several params of a tier-1 read, each is also sent alone in
  example 1's args, so a param the server ignores beside one it reads is caught; one read per
  changed param, at the site's pace. A param the server ignores is still not caught when the two
  answers differ for another reason (a timestamp, a shuffled order), when the op needs a browser
  (tier 3, whose per-param reads would not answer), or when example 2 changes only that param and
  the two answers happen to differ anyway.
- Chrome locks its profile to one process. An MCP server or `serve` keeps its Chrome open for two minutes
  after a call, so the next one does not start it again, and closes it as soon as another api-anything process
  needs the profile. That process waits up to 15 s, then fails with a hint. A browser attached with
  `API_ANYTHING_CDP` is one process's at a time in the same way.
- The Linux and Windows key stores are tested against stand-ins, not the real Secret Service or DPAPI.
- Optional request structure (a reply block that only some calls have) needs a separate op.
- Rescan only reads scripts that the page references directly. An id inside a lazily loaded
  chunk heals through recapture instead, which is slower.
- A site behind a bot wall that challenges a real Chrome as well needs you to clear it by hand
  (`api-anything login <site> --window`). There is no CAPTCHA solving and no TLS impersonation. A trigger run or
  repair that ends on a challenge that did not solve is `blocked` and marks nothing stale.
  [A browser you already run](#in-a-browser-you-already-run) (`API_ANYTHING_CDP`) runs the browser
  tiers in a browser that automation did not start; whether a given wall treats it differently is
  not tested. There, `login <site> --window` opens in that browser, and a challenge cleared in that
  window carries into later calls; one you clear in your own tabs does not, as they are a separate
  context.
- Paging returns the site's own next cursor, and only when the answer holds one. Numbered pages
  get no `nextPage`. When the output cap cuts a page, the cut items are on neither that page nor
  the next; use the local `more`/`get_result` continuation to recover them before following
  `nextPage`, or reshape the kept answer with `fields`.
- A readback finds what the read shows: a write the site lists later, or under a value other than
  the one sent, stays `accepted`. An older item with the same value passes for a new one, so find
  something only this write makes.
- The recorded answers in `test/fixture/sites/` prove that a bundled recipe still parses the
  answer it was recorded from, not that the site still answers that way. Ops that send a cookie or
  session value have none.
- A logout is told apart from a sign-in by comparing wall-clock times, so a clock that moves back can
  let a run's cookies through after it; and a sign-in window that was open across a logout saves what
  it sees when it closes.
- A tier-2 call waits for the site's pacing even past its own timeout.
- A page at an address that names a consent step and also holds the data is `ok` at tier 1 and a
  consent wall at tier 3.
- A DevTools endpoint (`API_ANYTHING_CDP`) that answers `/json/version` and then refuses the
  connection lets the window's signed-out probe reach the site before the login is refused.
- Cookies a site sets during a tier-2 fetch in a browser you already run (`API_ANYTHING_CDP`) are not
  merged into the jar.
- While api-anything is attached as a guest (`API_ANYTHING_CDP` without
  `API_ANYTHING_CDP_SESSIONS=user`), an `alert` or `confirm` that one of your own tabs shows in that
  browser is dismissed by the automation layer. With `API_ANYTHING_CDP_SESSIONS=user` it is left
  for you. In either mode a tab already showing one keeps api-anything from attaching until you
  answer it.
- `API_ANYTHING_CDP=chrome` and `API_ANYTHING_CDP_SESSIONS=user` are tested against a Chromium the
  tests start, not against a real Chrome: its prompt, its banner and a tab opened in the background
  of a window are untried.
- With `API_ANYTHING_CDP_SESSIONS=user`, a tab that a page opens by itself is api-anything's from
  the moment the browser reports it; what it sent before that passed no guard, which is why no run
  that clicks is made there.
- The kept cookie of a consent answered in the window, when the site gave it no expiry, lives in
  api-anything's own browser profile for 400 days (Chrome's longest), or until a logout or a new
  value; the jar keeps it until then too.


## Bundled sites

200 sites, 1,008 read operations and one write operation ship with the package (`api-anything sites`
from an empty home, 2026-12-24), and the catalog serves the same ones. They cover selected features, not whole sites.
On 2026-10-31, called from an empty home with their examples, 97 of the 99 operations that needed no
account in the first 55 sites answered with data. On 2026-11-26, `npm run verify:live` from an empty home on a cloud VM: 291 of the 323 operations then
bundled passed, 11 failed, 13 were inconclusive (a rate limit, a challenge or a server error) and 8
were skipped; the stale examples it found were replaced the same day.
`api-anything ops <site>` lists each op's params and caveats, and the
[catalog](https://api-anything-registry.forth-site.workers.dev) has everything agents shared since.

Known gaps (2026-11-26): `trip.listHotels` finds no hotels for destinations whose page puts an FAQ block before
the hotel list (London, Singapore). `linkedin` needs your account, and two `dominos-au` operations
(`findDeliveryStore` and `getMenu`) need a logged-in session for verification. From cloud
addresses Booking, YouTube video pages, Allrecipes, Ticketmaster and Wikidata often answer a
challenge instead of data. Reddit challenges plain HTTP from many networks, so its calls often need the
browser tier. `dominos-au` came in through `publish` from a contributor, `goodreads` was built by
the [explorer](../bench/explore/README.md), and `reddit` was the site agents asked for most.
`google-flights.priceCalendar` now requests the page's own calendar at tier 3 and returns only the
dates in `[start,end]`; it needs a browser instance Google does not treat as automated.

| site | ops | what |
|---|---|---|
| `365scores` | 8 | Fixtures, live scores and results on 365Scores for football, basketball, tennis, American football, baseball, hockey, handball, rugby and volleyball, with form, head-to-head, line-ups and tables. |
| `agoda` | 4 | Agoda signed out: hotels in a city with the real total for your dates, what a night costs day by day, and what guests say by topic. |
| `airbnb` | 6 | Search Airbnb stays by date and inspect public listings |
| `aldi` | 1 | Retailer descriptions and advertised technical details for public ALDI UK appliance product pages. |
| `aljazeera` | 1 | Read Al Jazeera English section fronts. |
| `alljobs` | 3 | Israel's AllJobs board: search open jobs by words, city and kind of job, count them, and read one job in full with its posting date and places. Results are in Hebrew. |
| `allrecipes` | 4 | Allrecipes recipes, logged out: keyword search, ingredients, steps, nutrition and embedded reviews. |
| `amazon` | 1 | Amazon.com product search |
| `amazon-ca` | 1 | Public Amazon.ca product search. |
| `amazon-in` | 1 | Public Amazon.in product search. |
| `anilist` | 5 | Anime and manga on AniList: search and rank by genre, season, format, status and score, full details with where to stream, characters and voice actors, and the airing schedule. |
| `apple` | 4 | Public US iPhone technical specifications from Apple model-family pages. Includes public iPhone, iPad and Mac model-family catalog links. Includes selected public US retail store business details and source-declared opening hours. |
| `apple-podcasts` | 10 | Apple Podcasts, signed out: search shows and episodes, a show's rating, reviews, episodes and related shows, and each country's charts. |
| `appstore` | 4 | Public App Store app listings, displayed reviews, developer shelves and US iPhone search results. |
| `arbeitsagentur` | 3 | Germany's public job board, the Jobsuche of the Federal Employment Agency: search jobs and apprenticeships by title and place, count them, and read one in full with pay when published. |
| `archive` | 2 | Search Internet Archive items and inspect Wayback Machine capture summaries without an account. |
| `artificialanalysis` | 9 | Independent benchmarks of AI models: intelligence index, price, output speed and latency per model and per API provider, plus image, video, speech and transcription leaderboards. |
| `arxiv` | 6 | Search arXiv papers by category, title, author, abstract and date, read abstracts, and list new and recent submissions. |
| `ashby` | 4 | Company job boards hosted on Ashby (jobs.ashbyhq.com/<company>): every open job with team, location, posting date and pay, and one job in full. |
| `auchan` | 1 | Public French product identities and general characteristics, without purchase-mode prices or availability. |
| `autoscout24` | 4 | Used and new cars across Europe on AutoScout24: search by make, model, price, year, mileage and country, count matches, and open a listing. |
| `autotrader-ca` | 4 | New and used cars in Canada on AutoTrader.ca: search by make, model, price, year, kilometres and province, count matches, and open a listing with its market price range. |
| `bbc` | 3 | Read BBC section fronts and public news articles. |
| `bbcgoodfood` | 2 | Signed-out recipe search and recipe details from Good Food public pages. |
| `bestbuy` | 6 | Best Buy US, signed out: search electronics with filters, compare names, ratings and review counts, price in USD, and customer reviews. |
| `binance` | 4 | Public spot market data from Binance: 24-hour price statistics for coin pairs, price candles and the order book. |
| `bing` | 1 | Public organic web search results from the signed-out Bing results page. |
| `bluesky` | 3 | Read public Bluesky profiles, author feeds and post threads without signing in. |
| `booking` | 4 | Booking.com stays, logged out: search a destination for dates, a property's details, and its rooms and rates for dates. |
| `cbr` | 3 | Official Bank of Russia data: ruble exchange rates for a day, a currency's history, and the key interest rate. |
| `chesscom` | 6 | Public Chess.com data: a player's profile, ratings and records, their games month by month with results and openings, their tournaments, the leaderboards and the daily puzzle. |
| `chownow` | 1 | Public restaurant identity and nested published menu data from ChowNow source documents. |
| `civitai` | 6 | Civitai's public model library, signed out: search and browse AI image models with their licence settings, versions, files and example images. Most mature models are filtered out. |
| `clinicaltrials` | 5 | Search the US registry of clinical studies by condition, treatment, place, status and phase, and read records, sites, outcomes and posted results. |
| `cnn` | 2 | CNN's public lightweight headlines and articles. |
| `commons` | 3 | Public Wikimedia Commons image search, file pages and category galleries. |
| `copart` | 4 | Used, salvage and repairable cars at Copart's online auctions: search lots by make, model, year, mileage, title, damage and place, count them, and open one lot. |
| `costco` | 1 | Public US product identity and descriptive metadata, without membership prices or availability. |
| `coursera` | 3 | Public course catalog search, course metadata and ordered specialization curricula from signed-out Coursera pages. |
| `courtlistener` | 7 | Search US court opinions and federal dockets by court, date and citations, read opinion text, and follow a case's filings. |
| `craigslist` | 3 | Search signed-out public listings in any Craigslist area and category, and read a listing. |
| `crates` | 8 | Search public Rust crates and inspect their releases, dependencies, reverse dependencies and owners, logged out. |
| `crossref` | 6 | Search metadata of 160 million scholarly works, resolve DOIs, list references, and find corrections and retractions. |
| `datagov` | 4 | Search the US government's open data catalog and get the download links of a dataset. |
| `dell` | 6 | Dell US store, signed out: search laptops, desktops, monitors and accessories with filters, compare configurations by price in USD and specs, product rating, availability and reviews. |
| `dexscreener` | 6 | Live prices, volume, liquidity, trades and market cap of tokens on decentralized exchanges across chains, found by name, token address or pair. |
| `disneyplus` | 3 | Public signed-out title metadata from Disney+ entity documents in the observed US English context. |
| `dockerhub` | 2 | Look up public container repositories and their first page of tags without an account. |
| `docsrs` | 3 | Read public Rust crate documentation and release overviews on docs.rs. |
| `dominos-au` | 3 |  |
| `duckduckgo` | 2 | Signed-out web search results and search autocomplete suggestions. |
| `ebay` | 6 | eBay (ebay.com), signed out: check a seller's feedback before buying, see what buyers paid for an item from that seller, browse a category's listings with prices, and today's deals. Search is not covered. |
| `ecb` | 2 | Get official euro foreign-exchange reference rates and recent currency history. |
| `edx` | 3 | Public provider course cards, course details and professional-certificate course membership from signed-out edX documents. |
| `endoflife` | 5 | Support and end-of-life dates for 490 products: languages, frameworks, databases, operating systems, devices and server software, with the latest version of each release. |
| `espn` | 12 | Scores, schedules, box scores, standings, injuries, and player profiles, season statistics and game logs from ESPN for the NFL, NBA, MLB, NHL, WNBA and US college sports. |
| `europepmc` | 5 | Search life-science papers and preprints with abstracts, and follow citations and references. |
| `eventbrite` | 3 | Discover featured events by city and read public event details. |
| `fab` | 4 | Fab, Epic Games' asset marketplace, signed out: search 3D models, materials, audio and tools by licence and price, one listing's licences and prices, its reviews, and a seller's listings. |
| `fandango` | 2 | Public movie discovery and metadata from Fandango search and movie overview pages. |
| `fandom` | 15 | Fandom's fan wikis (games, films, series, anime, books): find a wiki, search pages on one wiki or all, and read pages, infoboxes and categories of the Star Wars, One Piece, Marvel and Minecraft wikis. |
| `fda` | 8 | Search US recalls of drugs, food and devices, drug labels, adverse event reports, shortages and approvals. |
| `federalregister` | 7 | Search US federal rules, proposed rules, notices and presidential documents by agency, type, docket and date, and track their effective dates and comment deadlines. |
| `flashscore` | 2 | Public competition document pair navigation and identity/competition metadata for the fixture selected by a known football pair link. Pair links do not uniquely select a date or event. |
| `flightaware` | 3 | Live flight status: departure and arrival times, gates and delays of a flight, its past and coming days, and the flights between two airports. |
| `flipkart` | 7 | Flipkart India, signed out: search with filters and price range, product price in INR and availability, full specifications, rating breakdown and customer reviews. |
| `flixbus` | 2 | Public city stop directories and published route guide FAQs. |
| `fred` | 3 | U.S. and world economic data from the Federal Reserve Bank of St. Louis: find a series on rates, inflation, jobs or output, read its latest value and its history. |
| `freesound` | 6 | Freesound's Creative Commons sound library, signed out: search with licence and length filters, a sound's licence and facts, its credit line, packs, uploads and comments. |
| `github` | 13 | Public GitHub repository search, repository details, files, directories, releases, user profiles, issues and pull request lists, from github.com's own pages. With your own sign-in, `starRepo` stars a repository. |
| `github-rest` | 8 | Public GitHub users, issues, commits and topics by search, and one pull request with its comments, branches and tags, through GitHub's own REST API while logged out. |
| `goodreads` | 6 | Goodreads books, logged out: search, book details, an author's books, and community reviews. Explored and built by an agent with the api-anything skill (bench/explore). |
| `google-flights` | 3 | Logged-out one-way flight search and a cheapest-date price calendar on Google Flights. Prices in the requested currency (default USD), en-US. |
| `google-maps` | 9 | Google Maps signed out: search places by text or inside a map area, one place's details and opening hours, and directions with travel times by car, bike, foot or transit. English, US context. |
| `google-play` | 5 | Public Android app listing identity and displayed metadata in the response locale. |
| `govinfo` | 7 | Track US bills through Congress (status, actions, related bills, texts) and search federal publications. |
| `greenhouse` | 7 | Open jobs of any company that hires through Greenhouse, including those that show them on their own careers page: search by word, department or office, with posting dates, full descriptions and pay ranges. |
| `guardian` | 3 | Read Guardian news fronts, articles and topic pages. |
| `gumtree` | 3 | UK classifieds, signed out: search used and new items by place, price and distance, read a listing, and see how its seller is rated. |
| `gutenberg` | 8 | Find public-domain books by author, subject, bookshelf or popularity, read their records and full text. |
| `habr` | 1 | Habr (habr.com), the Russian-language IT community, logged out: one article or news item by id. Results are in Russian. |
| `hacker-news` | 7 | Hacker News front page (HTML) and story search via the Algolia index behind hn.algolia.com. Public, logged out. |
| `hays` | 3 | Public structured job metadata from Hays UK posting pages. |
| `healthline` | 1 | Public news article titles, source URLs, credits and publisher date labels. No article bodies or clinical guidance. |
| `hh` | 2 | hh.ru (HeadHunter), the largest Russian job board, logged out: vacancy search by keywords and region, and one vacancy's details. Results are in Russian. |
| `huggingface` | 10 | Hugging Face Hub: search and list public models, datasets and Spaces, and read their files and repository metadata while logged out. |
| `idealista` | 7 | Homes for sale and to rent in Spain on idealista: search by town or district, price, size and bedrooms, open a listing, and compare with the area's price per square metre over time. |
| `ietf` | 3 | Public RFC and Internet-Draft search and metadata from the IETF Datatracker. |
| `ikea` | 4 | Public signed-out IKEA US English category products, individual product metadata and selected-store visit details. |
| `imdb` | 1 | Find movies, TV series and people on IMDb |
| `indeed` | 4 | Job search on Indeed (United States): the first page of open jobs for words and a place, with company rating, pay and posting date, the total count, and Indeed's own suggestions for job titles and places. |
| `instacart` | 3 | Public city retailer directories, pantry category product discovery and product-detail metadata from Instacart. |
| `instagram` | 4 | Public Instagram profiles, logged out: profile details and the 12 most recent posts, read from the Relay data embedded in the server-rendered profile page. |
| `jet2holidays` | 1 | Public destination descriptions, popular resort labels and editorial activity categories. |
| `justwatch` | 1 | Regular public streaming, rental, purchase and other provider offers on US movie pages. |
| `kaggle` | 7 | Kaggle datasets, competitions and models: search and compare by votes, downloads, usability and size, dataset files, competition deadlines and prizes, and leaderboard scores. |
| `kalshi` | 6 | Prices on Kalshi, a U.S. regulated prediction market: find events, compare the odds of each outcome, read the rules, and chart prices. |
| `kayak` | 4 | Featured round-trip fares and historical monthly prices from KAYAK's public flight route guides. |
| `khan-academy` | 2 | Public course identity and ordered unit metadata from signed-out Khan Academy course pages. |
| `kiwi` | 5 | Kiwi.com signed out: flight search across a range of dates with total prices, one way and return, place ids, plus route deals and airport facts. |
| `kwork` | 6 | Kwork, the Russian fixed-price freelance marketplace, signed out: search services by price, delivery time and reviews, read one, check its seller and reviews, and list the jobs buyers posted. |
| `lever` | 2 | Public job boards hosted on Lever (jobs.lever.co/<company>), read through Lever's public postings API: a company's open postings, all or by team, department, location and type, and one posting's full description and salary range. |
| `linkedin` | 5 | LinkedIn read operations over the Voyager API: your own mini profile, a member profile, a company, people search, company search. Needs login: `api-anything login linkedin --profile <browser/profile>` imports your session. |
| `makerworld` | 5 | 3D models to print on MakerWorld (Bambu Lab): search and rank by downloads, likes, trend or date, with a model's details, ready print profiles (time, weight, printer) and ratings. |
| `mastodon` | 7 | Read public accounts and recent posts on mastodon.social without signing in. |
| `maven` | 5 | Java and JVM packages on Maven Central: search, versions with dates and licences, usage counts, and any version's POM: licence, project links, parent and dependencies. |
| `mcdonalds` | 2 | Public national US menu category product links and product descriptions. No restaurant pricing, availability or customized nutrition. |
| `mdn` | 3 | Search English web platform documentation, read article sections, and inspect browser compatibility data without an account. |
| `meetup` | 3 | Public event discovery and advertised schedules from signed-out Meetup pages. |
| `megabus` | 1 | Provider-advertised US route-guide identity, stop counts and travel summaries. |
| `metacritic` | 6 | Public title search, scores, critic reviews and browse lists from Metacritic. |
| `musicbrainz` | 7 | Search public artists, releases and recordings, and inspect artist and release pages. |
| `myanimelist` | 10 | Anime and manga on MyAnimeList: search with filters, rankings, seasonal charts with where to stream, details, episodes with ratings, recommendations and reviews. |
| `myntra` | 5 | Myntra India fashion and beauty, signed out: search with brand, colour, size and price filters, product details with price in INR, sizes in stock and seller, and customer reviews. |
| `nasa-images` | 2 | Search NASA's public image, video and audio library and find available media assets. |
| `nasdaq` | 14 | U.S. stocks on Nasdaq's site: quotes, statements, EPS forecasts and surprises, price targets, dividends, price history, a screener, and earnings, dividend and IPO calendars. |
| `netflix` | 3 | Public signed-out title metadata from Netflix title documents in the observed US English context. |
| `newegg` | 6 | Newegg US, signed out: search computer parts and electronics with filters, compare specs, prices in USD, stock, marketplace sellers' offers and customer reviews. |
| `nexusmods` | 7 | Game mods on Nexus Mods: find games and mods, rank them by downloads or endorsements, and read a mod's details, requirements, files and changelogs, and mod collections. |
| `nike` | 5 | Public US catalog categories, product details and initial free-text search shelves, signed out. |
| `npm` | 7 | Search public JavaScript and TypeScript packages, inspect npm releases and dependencies, and read download counts. |
| `npr` | 3 | NPR's public text-only front page, sections and articles. |
| `nse` | 13 | National Stock Exchange of India: share quotes with order book and delivery, index values and constituents, daily price history, option chains, announcements, dividends and splits, results filings and shareholding. |
| `nuget` | 6 | .NET packages: search, one version's licence, vulnerabilities and deprecation, the version history with per-version warnings, and dependencies per target framework. |
| `nvd` | 8 | CVE records from the US National Vulnerability Database: search by words, severity, product or date, CVSS scores, affected products, change history and known exploited vulnerabilities. |
| `olx` | 4 | OLX Poland classifieds, signed out: search used and new items by city or category with price, condition and sort filters, read a listing, and check its seller's rating. |
| `ons` | 4 | Search UK official statistics and read time series and bulletins on inflation, GDP, wages and unemployment, and see what is released when. |
| `openalex` | 6 | Search 250 million scholarly works of every field, count them by year or field, and follow citations and references. |
| `openfoodfacts` | 1 | Look up public food product information by barcode. |
| `openlibrary` | 7 | Open Library (the Internet Archive's book catalog): book search from the site's search page, and a work's or an author's record from the site's own JSON. Public, logged out. |
| `openrouter` | 9 | Compare AI models and the providers that serve them: search by price, context, modality and feature, price and speed per provider, and rankings by real usage. |
| `openstreetmap` | 4 | Reverse-geocode coordinates and get driving, walking, and cycling directions using OpenStreetMap's public map. |
| `osv` | 5 | Known vulnerabilities in open-source packages by ecosystem, package and version: npm, PyPI, Go, Maven, NuGet, crates.io, RubyGems, Packagist and Linux distributions. |
| `packagist` | 7 | PHP packages for Composer: search, latest release and licence, version history, security advisories, abandoned packages and their replacements, downloads and dependents. |
| `pinterest` | 1 | Public signed-out Pinterest search suggestions from the frontend typeahead. |
| `pkggodev` | 3 | Search and inspect public Go packages and their documentation indexes. |
| `polyhaven` | 6 | Poly Haven's free CC0 HDRIs, textures and 3D models: find by category, licence and credit, specifications, and download links. |
| `polymarket` | 5 | Prediction market odds: find events, see the price of each outcome with volume and liquidity, read the resolution rules, and chart how odds moved. |
| `printables` | 5 | 3D models to print on Printables: search and rank by downloads, likes, makes and rating, with a model's files, ready G-code, print time, material, license and price. |
| `pubmed` | 7 | Search biomedical literature in PubMed and PubMed Central, read abstracts and open-access full text, and follow citations, references and similar articles. |
| `pumpfun` | 7 | Coins launched on pump.fun and other Solana launchpads: search, trending, new and nearly graduated boards, price candles, trades and holder concentration. |
| `pypi` | 3 | Public Python project metadata, release history and release files from PyPI project pages. |
| `pythondocs` | 3 | Read Python 3 documentation pages and standard library API entries, and browse the module index without an account. |
| `recreationgov` | 8 | US federal campgrounds, permits and tours: which campgrounds have free sites on given dates near a place, each site's nights, prices, visitor scores, alerts and when bookings open. |
| `reddit` | 12 | Reddit, logged out: search posts, comments and subreddits by age and order, page through feeds, read a post with its comments, and a subreddit's rules. Reddit challenges plain HTTP from many networks, so a first call can take the browser tier. |
| `redfin` | 8 | US homes on Redfin: search homes for sale and recent sales with price, size and bed filters, count them, read a home's facts and price history, and compare with nearby sales and market trends. |
| `resy` | 4 | Restaurant tables signed out: which places near a point are free on a day for a party, a restaurant's details, its calendar and its free times. |
| `rfceditor` | 1 | Public RFC text from the RFC Editor. |
| `rightmove` | 6 | UK homes for sale and to rent on Rightmove: search by price, beds and area, open a listing, and compare with recorded sold prices. |
| `rome2rio` | 3 | How to get from one place to another by train, bus, plane, ferry, car or taxi: every option with its duration and usual fare, and the operators to buy from. |
| `rottentomatoes` | 5 | Public movie search, scores, TV series profiles and movie lists from Rotten Tomatoes. |
| `rubygems` | 5 | Ruby gems: search, latest version, licences, release history, dependencies of any version, downloads and reverse dependencies. |
| `sam` | 7 | Search US federal contract opportunities and assistance programs, read notices, list their files, and follow amendments. |
| `samsung` | 6 | Samsung's own stores by country, signed out: list phones, TVs, tablets, watches and appliances with filters, compare models by price, stock, rating and review count, full specifications and customer reviews. |
| `screener` | 11 | Financials of Indian listed companies: ten years of profit and loss, balance sheet, cash flow and ratios, quarterly results, shareholding, peers, price and valuation history, and public stock screens. |
| `smartrecruiters` | 6 | Jobs of companies that hire through SmartRecruiters: search a company's whole board by word, place, department and date, with counts, and read one job in full. |
| `sofascore` | 20 | Live scores, fixtures, results, line-ups, ratings, form, head-to-head, statistics and tables on Sofascore, for football, basketball, tennis and other sports, with team and player details. |
| `soundcloud` | 5 | SoundCloud, signed out: search tracks, find Creative Commons music by what its licence allows, and read a track, an artist and their uploads. |
| `spotify` | 5 | Public track, album, playlist, artist and podcast episode metadata from Spotify embed documents. |
| `stackoverflow` | 6 | Stack Overflow questions and answers: search with tags and filters, full question and answer text with scores, related questions, and tags. |
| `steam` | 5 | Public Steam storefront product search without an API key. |
| `stockanalysis` | 12 | Company financial statements, ratios, valuation statistics, analyst ratings, dividends and price history for U.S. and foreign stocks, and a stock screener with about 300 fields. |
| `substack` | 4 | Substack, signed out: find writers and publications, search posts, list a publication's posts and read one. |
| `target` | 4 | Target US, signed out: product details, specifications, variants, rating breakdown and customer reviews. Search and prices are not covered. |
| `telegram` | 4 | Public Telegram channels through the t.me web preview, signed out: a channel's details, its posts with paging, search inside a channel, and one post. |
| `thetrainline` | 3 | Train routes in Britain and Europe: how long a route takes, how many trains a day, first and last departure, operators, sample departures, fares-from and practical questions. |
| `threads` | 5 | Threads, signed out: search public posts by words with their likes and replies, and read a public account, its latest posts, one post and its replies. |
| `ticketmaster` | 3 | Search public event metadata from the Ticketmaster US frontend. |
| `tiktok` | 3 | Public TikTok profiles and videos, logged out: a profile's bio and counts, and one video's caption, stats, music and author, read from the data embedded in the server-rendered page. |
| `timeanddate` | 2 | Local time, time zones and public holidays from timeanddate.com |
| `tmdb` | 7 | Films, series and people on The Movie Database: search, details with scores and votes, cast, where to watch by country, episodes, popular and top rated lists, and reviews. |
| `toscrape` | 4 | The toscrape.com scraping sandbox, read from its server-rendered pages: books.toscrape.com (a fake bookstore: a category's books and a book's details) and quotes.toscrape.com (quotes by tag and an author's bio). |
| `tradingview` | 6 | Stock screener over any country's listings, side-by-side comparison of named stocks, headlines, instrument details and U.S. sector lists from TradingView. |
| `treasury` | 5 | Official U.S. Treasury data: the daily yield curve, real yields and bill rates, average interest on the debt, and total public debt. |
| `trip` | 1 | Public destination hotel lists from Trip.com landing pages, without dates or live availability. |
| `trustpilot` | 6 | Company ratings and customer reviews on Trustpilot: find a company, its score, review counts and how it replies, its reviews by stars, date, language and words, and the companies of a category. |
| `twitch` | 9 | Public Twitch data without an account: live streams overall and by category, top categories, category and channel search, a channel's live status, followers and schedule, its past broadcasts and top clips. |
| `ulta` | 3 | Public US beauty product documents. |
| `uniqlo` | 7 | UNIQLO US, signed out: search clothes with gender, colour, size and price filters, price in USD, rating, stock by colour and size, and customer reviews. Also product metadata from the Denmark store. |
| `usaspending` | 8 | Search US federal contracts and grants, read an award and its changes over time, and rank recipients. |
| `usgs-earthquakes` | 3 | Explore recent earthquakes and search the USGS earthquake catalog. |
| `vinted` | 3 | Vinted US second-hand marketplace, signed out: search items with price, condition and category filters, and read one item. |
| `waitrose` | 2 | Public UK product document metadata without a selected store. |
| `weathergov` | 3 | Get public US National Weather Service point forecasts, hourly tables, and current weather observations. |
| `wellfound` | 5 | Startup jobs on Wellfound (formerly AngelList Talent): open jobs by role and city or remote, how many there are, one job in full with salary, and a startup's size, funding and open job count. |
| `wikidata` | 3 | Public Wikidata entity search, selected item claims, and English label resolution. |
| `wikipedia` | 10 | English Wikipedia: search, article text, links, sections, categories, summaries, languages, Main Page highlights and public revision history. Public, logged out. |
| `wikiquote` | 3 | Public English Wikiquote title suggestions, selected quotation list items and the current quote of the day. |
| `wikivoyage` | 3 | English Wikivoyage destination search, summaries and travel-guide sections, available logged out. |
| `wiktionary` | 3 | Public dictionary entry definitions, title suggestions, and English IPA pronunciations from English Wiktionary. |
| `workable` | 7 | Jobs of companies that hire through Workable: search one company's board, list all of it with dates, search every company at once on jobs.workable.com, and read one job in full. |
| `workday` | 13 | Search the careers sites that companies run on Workday (<company>.wd5.myworkdayjobs.com): open jobs by word, location and category, filter values with counts, and one job in full. One set of operations per Workday data centre: wd1, wd3, wd5, wd12. |
| `worldbank` | 5 | Get development indicators by country and year, find indicator codes by topic, and search World Bank reports. |
| `x` | 3 | Public X (Twitter) profiles and posts, logged out: account details and follower counts, an account's newest posts, and any post by ID with its text, media and counts. |
| `yahoo-finance` | 9 | Quotes, key statistics, yearly financial statements, analyst estimates, price charts, news, symbol search and ready-made stock lists from Yahoo Finance, for listings worldwide. |
| `yandex` | 2 | Yandex Weather (yandex.ru/pogoda), logged out: current weather and the hourly forecast for a city. Results are in Russian. Yandex web search and Yandex Market answer a SmartCaptcha to automated browsers, so they are not covered. |
| `ycombinator` | 7 | Y Combinator's startup directory and job board: find funded companies by words, batch, industry and hiring, read one company's profile and news, and list open startup jobs with pay, equity and visa. |
| `youtube` | 7 | Search YouTube videos and browse public video and channel details |
| `zalando` | 7 | Zalando UK, signed out: search fashion with brand, colour, size and price filters, product price in GBP, stock by size, rating and customer reviews. |
| `zoho-books` | 25 | Zoho Books (US data center), signed in: invoices, customers, items, quotes, expenses, customer payments, accounts, bank accounts and transactions, and reports. Needs `api-anything login books.zoho.com`; omit `organization_id` to use the organization last opened in the browser. |

## Prior art

| project | the honest difference |
|---|---|
| [unbrowse](https://github.com/unbrowse-ai/unbrowse) | Learns routes passively from browsing; its inference runs on a closed server, and drift is handed back to the agent to re-capture. api-anything is local, learns from known example values, and repairs the template itself. |
| [Integuru](https://github.com/Integuru-AI/Integuru) | An LLM picks the request and writes Python code for it (AGPL). api-anything learns deterministically, with no LLM, and stores data rather than code, so a single executor can heal any site. |
| [reverse-api-engineer](https://github.com/kalil0321/reverse-api-engineer) | A coding agent writes a per-site client and hardcodes the captured credentials in it. api-anything keeps credentials out of specs, and it heals at runtime instead of re-running an agent. |
| [mitmproxy2swagger](https://github.com/alufers/mitmproxy2swagger) | Turns proxy captures into OpenAPI docs, with a human editing templates in between. It is a documentation tool: it has no replay, auth, or drift handling. |
