/**
 * The CLI's usage and each command's --help text. No imports: the entry point prints these without
 * loading the rest of the CLI.
 */
export const HELP: Readonly<Record<string, string>> = {
  login: `api-anything login <site|url> [--profile "Chrome/Profile 1"] [--window [--accept-confirms]] [--cookies <file>] [--site <name>]
  By default imports the site's cookies from your everyday browser (you are almost always already
  signed in there, so no password and no re-doing 2FA). Prints which profile was used and the cookie
  NAMES only (plus the profile's display name and Google account). The imported session is the SAME
  one as your browser: if the site logs it out, both go. The first import of a domain from a browser
  profile asks first, on the terminal: Import <domain> cookies from <profile>? [y/N]. Without a
  terminal it reads nothing and refuses; --window and --cookies need no terminal, and a later import
  of that domain from that profile asks nothing. API_ANYTHING_ALLOW_IMPORT=github.com,linkedin.com
  pre-approves those domains for automation you set up. On macOS, choose Allow on the Keychain
  dialog, not Always Allow.
  <site|url>  a site name (linkedin), a domain (linkedin.com, www.linkedin.com) or a URL
  --profile   the browser profile to import from, e.g. "Chrome/Profile 1". Needed when several
              profiles are signed in to the site (possibly different people's accounts): login
              then lists them with their names and emails instead of guessing. The choice is
              remembered: a later automatic re-import uses the same profile.
  --window    open a visible browser window to sign in by hand (an independent session); also the
              automatic fallback when nothing is importable. This is where you solve 2FA/captchas.
              It counts as a sign-in only if a login cookie appears or changes while it is open.
              Without one, what the site set there that is no known tracker (a cookie-consent
              answer, a cleared challenge) is kept for the site: ok:true, loggedIn:false, with kept,
              a warning and a next. With nothing of that either, ok:false and the stored session
              is kept. With API_ANYTHING_CDP set, it is a new window of that browser. With
              API_ANYTHING_CDP_SESSIONS=user it opens nothing (opened:false): your own specs use
              that browser's own sign-ins, so you sign in there, in a tab of your own.
  --accept-confirms
              with --window: answer OK when the site itself asks something with a browser confirm()
              ("Members only. Do you agree?"). You agree to whatever it asks, unread; what was accepted
              is said here. Without it the window answers Cancel and says so. Another site's page or
              frame is always declined. Needs a terminal with a person at it.
  --cookies   import a cookies.txt (Netscape) or JSON export (Cookie-Editor / Playwright), for CI
  --site      with a page's URL: the name to keep its session under when no site has it yet, as a
              learn_site, add or capture hint gives it, so the learning that follows finds it there
  Output: loggedIn, renewed (new login cookies), and a warning when the cookies show no sign-in or
  are the ones the session already had. Cookies every signed-out visitor gets never count.`,
  logout: `api-anything logout <site|url>
  Removes the stored session, this site's cookies in api-anything's browser profile, and every saved
  capture (each is a copy of its run's cookies). It takes what login takes, and needs no key. When the
  profile could not be cleared (another api-anything process holds it, no browser is found here, or
  the site's domain is not known because its spec cannot be read) it answers ok:false with what to do:
  the profile may still hold the site's cookies. profile "cleared" means its cookies and what its
  pages stored there (localStorage, IndexedDB); "cookies-cleared" means the storage could not be
  cleared, as why says. With API_ANYTHING_CDP_SESSIONS=user the attached browser is yours and is left
  as it is: browser says it keeps its own sign-in, which calls of your own specs still use.`,
  sessions: `api-anything sessions [site]
  Lists each stored session, from local files only: site, loggedIn, source (the browser and profile it
  was imported from, window or file; none when no login is on record), signInCookies (names, never
  values), expiresAt (when the earliest of them expires; absent when none says) and updatedAt.
  problem is session_expired, or session_expiring within 3 days of the end, with the next that renews
  it; status says the same for sites whose operations need a sign-in. A session file that cannot be
  opened is an entry with error and next. Nothing is sent.`,
  capture: `api-anything capture <url> [--steps <json>] [--soft-from <url>] [--example k=v]... [--write] [--limit n] [--outline]
  Loads the page in the browser and lists the requests it made, noise filtered and ranked (requests carrying
  the --example values first). Saves everything as a capture id for: add --from <id> --pick-request <n>,
  and for: inspect <id> <n>. Captures hold cookie values; the newest 20 are kept, none past 24 h.
  --steps      JSON array of {action: click|fill|press|wait|goto, selector?, value?, state?, ms?}; a wait
               ends when its selector is visible (or its state: attached, hidden, detached) or the page
               shows its value as text, with ms as the limit; with neither it sleeps ms
  --soft-from  load this page first, then navigate in-app to <url> (SPAs only fire their data XHRs that way)
  --write      abort every non-GET request, and every xhr/fetch sent during --steps, before it leaves the browser.
               Without it, a POST, PUT, PATCH or DELETE sent once the steps run is stopped too (a GraphQL query
               passes): the page loads as usual, and a click that would place an order places none
  --outline    for the top 3 candidates, summarize the response instead of making you inspect it: where the
               example values are, a suggested --extract and --pick fields with samples, JSON the page
               embeds (a ready --embedded regex), and a repeated HTML list as a ready --html recipe
  Output: capture (the id), candidates, next (what to do). blocked: the bot challenge the site served.
  pageStatus: the page's own HTTP error, when a request it loaded is recommended all the same.
  stopped: the requests the steps sent that were stopped without --write (method and path); nothing was sent.
  pages: lists the capture loaded two pages of (a "Show more" in --steps): the two requests, the paging
  found (the param and where page 1's answer gives its value), and the add flags that learn the list.`,
  inspect: `api-anything inspect <captureId> [<requestId>] [--extract <path>] [--pick a,b] [--html <json>] [--embedded <regex>] [--outline] [--example k=v]
  No browser. Without a request id, lists every request in the capture. With one, shows its request and
  response through add's recipe flags, so a recipe is tried here first: --extract (also spelled --path),
  --pick, --html, --embedded. A path, selector or regex that finds nothing fails (exit 1). An empty
  list at a path is a result, and so is an --html items selector "<container> <item>" whose container
  is on the page with no item in it (data: [], with a note).
  --outline summarizes the response (as capture --outline does) instead of printing it.
  Without a request id it also lists pages, as capture does.
  A request's URL and body show the run's cookie and storage values as refs ([cookie:x]), except
  one equal to an --example value.`,
  add: `api-anything add <site> <op> (--trigger <url-template> | --har <file>) --example k=v [--example2 k=v] [options]
  Runs the trigger twice in the browser (with --example, then --example2 or --example again), picks the request
  carrying the example values, and saves the learned operation to ~/.api-anything/sites/<site>.json.
  --har <file>    learn from a HAR 1.2 exported by a browser's Network panel, with no browser: one run, request
                  ids in file order (--pick-request <n>), and the page taken from its document request unless
                  --trigger says otherwise. A HAR records writes after they were sent, so --write is refused,
                  and --example2 needs two runs. Everything else works as any add. A HAR is the browser's
                  whole traffic record and can carry cookies or tokens for other hosts: export only the
                  requests to learn, and review it before sharing.
  --trigger       page URL with {param} placeholders, e.g. https://site.com/u/{name}
  --steps <json>  UI steps after load, [{action: click|fill|press|wait|goto, selector?, value?, state?, ms?}];
                  {param} is filled in selector/value. A wait ends when its selector is visible (or its
                  state: attached, hidden, detached) or the page shows its value as text, with ms as the
                  limit; with neither it sleeps ms
  --soft-from     neutral page to load first, then navigate in-page to the trigger
  --match k=v     pin the request: method=, host=, path= (* = one segment), operationName= (or JSON).
                  Without --write, a POST, PUT, PATCH or DELETE the steps send is stopped unless it is this
                  one (or a GraphQL query), and one on the page's own site fails the add before run 2
  --from <id> --pick-request <n>   learn from a saved capture instead of running the trigger (no browser).
                  Every add saves its own runs as captures, so a wrong recipe is fixed this way: add the op
                  again --from the capture it was learned from, with the recipe flags (--extract, --pick,
                  --html, --embedded). With no --example the op's stored examples are used, so the capture
                  must carry them; from a capture made with other values, pass those with --example
  --from2 <id>    a second capture, made with the --example2 values, for the two-run diff; with --from,
                  --example2 needs it: capture the page again with those values
  --extract <path>  dot/bracket path into the response; [*] collects from every array item (sections[*].items)
  --pick a,b.c,name=x.y  fields kept per item; name=path renames the key, name=path~regex keeps regex group 1
  --html <json>   {"items":"<css>","fields":{"name":"<css>[@attr]"}} for server-rendered pages;
                  "all:<css>[@attr]" returns every match as a list (genres, tags); "empty":"<css>" names the
                  element a page with no results shows instead of the list, so such a page answers []
  --embedded <regex>  JSON inside the page: group 1 marks where the JSON value starts; then --extract
  --response-file  the answer is a file (a PDF, an image): learns the request answered with one that carries the
                  example values (or --pick-request's), with no recipe. call saves it under --files-dir
  --public <name,...>  a header, or a credential-like field such as api_key, whose value is the same for every
                  visitor (a web app's bearer): kept literal unless the value is in a cookie or the page's
                  storage. A per-session field (token, csrf) stays a reference. Only when it is not the user's
  --write         the op changes state: it is learned from intercepted, aborted requests only. A request a
                  --write capture aborted, or an existing write learned again, needs --write: neither is
                  ever saved as a read
  --description <text>  what the op is for; an op added again with no --example keeps the one it had ("" clears it)
  --enum name=a,b,c  the values a param takes: the site's whole set (its picker's options), not only the
                  example's; a call with another is refused as input, and nothing is sent
  --min name=n, --max name=n  bounds on a param's value read as a number (a page, a count, a price)
  --paging <param>[=<path>]  a read whose list pages: <param> takes the next page, and <path> (in the
                  whole response, before --extract) is where the response gives the next page's cursor,
                  which a call returns as nextPage (hasMore false: the site said there is no next page).
                  Without =<path> the pages are numbered, and a call says nothing about the next one.
                  The param must be in the request: to page by a cursor, learn the op from the request
                  that loads page 2 ("Show more"), so the cursor is a param. <path>~<regex> keeps the
                  regex's group 1 from the string there (a next-page URL: meta.next_page~[?&]page=([^&#]*)).
                  capture lists the pages it finds, and add warns when the capture shows this list pages
                  An op learned again keeps its params' allowed values and descriptions, its checks,
                  its paging and its readback.
  Output: preview (what a call returns, from the captured response), warnings (read them), captures.
  replaced: an op of that name was learned again. unproven: example 2 was answered with example 1's
  data, or (example 2 changing several params of a read) one of them sent alone in example 1's args was,
  so nothing shows the server reads those params (publish refuses the op until it does).
  An op whose captured response is a bot challenge, a sign-in page, a rate limit or a server failure
  is not saved.`,
  call: `api-anything call <site> <op> [k=v ...] [--json <args-object>] [--file name=@path ...] [--files-dir <dir>] [--fields a,b] [--max-chars n] [--max-age <duration>] [--changes] [--changes-only] [--watch <name>] [--min-interval <duration>] [--timeout <duration>] [--allow-writes] [--again] [--idempotency-key <k>] [--max-tier 1|2|3] [--force] [--dry] [--format csv|tsv|jsonl] [--out <file>] [--overwrite] [--trace]
       api-anything call <url> [k=v ...] [the same flags]
  With a page's address, calls the one read on this machine whose page it is, with the args it holds
  (k=v adds to them or replaces them); resolved says which. When several reads share the page the
  likeliest is called, and resolved.also has the commands of the others. When none has it, or reads
  of two sites do, nothing is called: it prints the candidates, as resolve does, and exits 1.
  Calls an operation: {ok, class, data, tier, healed?, heal?, ms, next?}; a failure also says retry
  (safe, after_wait, after_fix, no), retryAfterMs and nextCall, and a write says write (not_sent,
  not_applied, accepted, may_have_applied, applied: its readback found it). A paged read says
  nextPage (pass it as the op's paging param) and hasMore, and total when its spec has paging.total:
  how many the site counts in the whole list. A call that healed the op says how and
  what changed in its request in heal (undo: api-anything revert <site> <op>). --dry prints the
  request with credentials redacted.
  --json -         read the args object from stdin (at most 4 MiB); k=v args override its keys
  --where <cond>   a read: only the items of its list that hold it (repeat it: all must hold):
                     title~engineer     contains     title!~senior  does not contain
                     city=London        is           city!=London   is not
                     price<500  price<=500  posted>2026-12-01  rating>=4.5   numbers and ISO dates
                     salary             has a value  !salary        has none
                   'title~engineer|developer' is either, 'city|office~london' in either field. Quote it:
                   the shell reads < > | ! and $. Text ignores case; $1,299.00 is a number. An item whose value is missing or cannot
                   be compared matches none. filtered says how many matched of how many were read, and
                   pageOnly that other pages were not searched
  --sort <field>   order the items, -field for descending; those with no value come last
  --limit <n>      the first n items after sorting; -n the last n
  --fields a,b     project each extracted item (pick paths, including name=path); not site args
  --max-chars n    data budget, 256 to 200000 JSON characters (default 20000)
  A cut answer has resultId, more and truncation: what was kept against the total and the cap, with
  no sentence to parse; retrieve the rest locally with api-anything result, not nextPage.
  --format csv|tsv|jsonl  a read: print the answer's rows alone, all of them (--max-chars cuts none).
                    Rows are a list of objects, or the one list inside the answer; columns are every
                    key, or --fields in order; a nested value is JSON in its cell. In csv and tsv, text
                    that starts with = + - or @ and is not a number gets an apostrophe in front, so no
                    spreadsheet runs it; jsonl is exact
  --out <file>      write the rows to a file (0600) and print one line about it: path, format, rows,
                    bytes. Without --format, the name says it: .csv, .tsv, .jsonl or .json. A failed
                    call writes nothing. A file that exists is replaced only with --overwrite
  --trace           add trace: each attempt the call made (tier, class, status, contentType, reason, ms,
                    step: retry, plain, example, recovery or heal, and at tier 3 the page it ended on),
                    to see why it was slow or failed. Redacted as reason is; changes nothing else
  --max-age <d>    a read: answer from the last ok answer kept for the same args when it is at most
                    this old (30s, 10m, 2h, 1d), sending nothing: cached, ageMs. Kept only for calls
                    with --max-age or --changes, in ~/.api-anything/snapshots (0600, 30 days unused)
  --changes        a read: changes {since, added, removed, changed, unchanged} against the previous
                    ok answer for the same args ({first: true} the first time); list items are told
                    apart by the op's key, an id-like field (id, url, ...) or a hash
  --changes-only   changes without data, for cheap polling
  --watch <name>   whose baseline --changes compares with and moves on (default "default"): two
                    watchers of one query each see every change. Implies --changes. A --max-age
                    answer never moves a baseline
  --min-interval <d>  the least gap between this site's sends: 0 (none), 50ms, 2s, at most 1h. The
                    default is 1s apart with jitter; a spec's pace still sets a floor under it
  --timeout <d>     how long to wait for an answer: 1s to 10m (default 30s); API_ANYTHING_TIMEOUT_MS sets the
                    default in milliseconds and the flag wins
  A site's budget (its spec's pace; API_ANYTHING_PACE="interval=2s,perHour=60,<site>:perHour=30"
  overrides it) answers rate with retryAfterMs and budget, sending nothing, once it is spent.
  --file name=@path  a write's file param: reads the file only when --files-dir (or
                    API_ANYTHING_FILES_DIR) names the directory it may come from; there is no default.
                    The real path must stay inside it. Sends the bytes once, at tier 1 or 2.
  --files-dir <dir>  also where a read that answers a file saves it: data is {name, type, bytes, sha256,
                    path}, never the bytes. Without a directory there is no path, and next says so. A taken
                    name gets a number; nothing is overwritten
  --again          send a write refused as a duplicate (the same args within 10 minutes, and the
                    first may have gone through): only when the user checked the site
  --idempotency-key <k>  on the first call: a repeat of the write with the same key returns that
                    call's record (added only to a retry, the retry is still a duplicate)
  --force           send during an operation or site cool-down. A rate limit waits for its
                    Retry-After (at most 30 minutes), or 3 minutes with no timing. A block at
                    every tier waits 10 minutes. A successful force clears the waits it bypassed.
                    A login clears all waits for the site`,
  resolve: `api-anything resolve <url>
  Finds the operations on this machine whose page an address is, with the args it holds: a pasted
  https://arxiv.org/abs/1706.03762 is arxiv getPaper id=1706.03762. Prints candidates {site, op,
  description, args, command}, the closest first; run the command of the one you want. Reads only.
  Nothing is sent. An arg that looks like a credential is not printed, and redacted names it. Exit 1
  when no read has the address as its page.`,
  batch: `api-anything batch [--input <file> | -] [--concurrency 1..4] [--limit 1..200] [--where <cond>] [--sort <field>] [--max-tier 1|2|3] [--max-age <duration>] [--changes] [--changes-only] [--watch <name>] [--min-interval <duration>] [--timeout <duration>] [--files-dir <dir>]
  Read JSONL {id?, site, op, args?, view?} from a file or stdin (the default), at most 4 MiB.
  Write one JSONL {id, site, op, ...callResult} per line in input order. Missing ids are 1-based
  line numbers. A malformed line answers input without echoing its contents. Empty input is empty.
  Sequential by default; concurrency is across sites only, with the usual pacing and cool-downs.
  --limit lowers the 200-line cap; oversized input is rejected before any calls. Sites must already
  be installed (pull one first). Writes answer input: "writes are not batched". --max-age, --changes,
  --changes-only and --watch apply to every item, as for call, and --min-interval as it does there.
  --timeout sets the wait for each item's answer, as for call, and overrides API_ANYTHING_TIMEOUT_MS.
  --where and --sort choose from every item's list, as for call; an item's view {where, sort, limit,
  fields, maxChars} wins over them. --limit is the batch's own.
  --files-dir is where every item that answers a file saves it, as for call.
  Exit 0 if every item is ok, otherwise 1. Failures do not stop later items.`,
  result: `api-anything result <resultId> [--offset n] [--where <cond>] [--sort <field>] [--limit n] [--fields a,b] [--max-chars n] [--format json|csv|tsv|jsonl] [--out <file>] [--overwrite]
  Reads a kept answer locally, with no site request or spec change. offset is an item index.
  Use what is in more to continue the same view. --where, --sort, --limit and --fields are call's:
  another filter of a kept answer needs no request.
  With --format json, data is a serialized-JSON fragment and offset counts characters: concatenate
  fragments and JSON.parse once complete. This recovers oversized single items and objects.
  --format csv, tsv or jsonl, or --out <file>, writes the whole kept answer's rows, as call does.
  Answers expire after 15 minutes, or sooner when 20 newer answers displace them.`,
  run: `api-anything run <name> [k=v ...] [--json <object | ->] [--new [--key <field>]] [--out <file>] [--format csv|tsv|jsonl] [--overwrite]
  Runs a program an agent kept (run_program with keep): the whole job again, with no agent.
  k=v and --json are its input, over the input it was kept with (programs <name> shows it).
  Prints {ok, data, log?}, or with --out (or --format) writes the rows, as call does.
  --new       only the rows that no earlier --new run with the same input had; the first run has them
              all (first: true). With --out nothing is written when there are none
  --key       the field that tells one row from another; by default a row is new when anything in it is
  It only reads, in a JavaScript engine of its own with no files, network or environment.
  For a schedule, use cron or the Task Scheduler, for example every Monday at 9:
    0 9 * * 1  api-anything run london-jobs --new --out ~/jobs.csv --overwrite
  Exit 0 when the program ran, otherwise 1.`,
  programs: `api-anything programs [<name>] [--remove]
  The programs kept on this machine, with their input; with a name, that one and its code.
  --remove deletes it.`,
  verify: `api-anything verify [site ...] [--user] [--strict]
  Calls every read operation with its stored example args and its checks, healing as needed (a stale
  mark does not hold a heal back here), and judges each case: pass, fail, or inconclusive (a challenge,
  a sign-in page, a rate limit, or a server that failed or could not be reached: it says nothing about
  the op). The outcomes are kept per op, for publish, each case with since (when it began answering
  this outcome); the output says which ops are newlyFailing, recovered, and failingSince when. A read
  learned signed in is skipped ("needs login") while no login is on record for the site. A write is
  never sent: it gets a preflight (its template builds from its example and the session, a missing
  session value needs a trigger run, the login it was learned with against the jar now, how its
  readback's own cases did, and how many of its writes in the ledger were sent and never confirmed).
  An op marked unproven loses the mark when two passing cases that differ only in its unproven params
  answer differently. A paged read also asks for the page after its example's ("next page"): an
  answer with only page 1's items again fails. No site means every known site; --user means the
  user's own (in ~/.api-anything/sites).
  Exit 0: every counted case passed. 1: a case failed, or a site could not be verified. 2: nothing
  failed and a case was inconclusive. --strict exits 1 for an inconclusive case, or a write whose
  preflight is not ok; otherwise a preflight never sets the exit code.`,
  check: `api-anything check <site> <op> [k=v ...] --expect result|empty|input [--purpose <text>]
  Records a check on a read: args a human confirmed on the site, and what the site answers them with
  (result: data; empty: no data, the site's own no-results; input: the site refuses the args). verify
  runs it; publish refuses while one fails, and shares the checks with the spec, so use only public
  values. Choose values that exclude something: an empty check (a filter no row passes) shows a param
  the server ignores. A check with the same args replaces the old one; remove one by editing the spec.`,
  readback: `api-anything readback <site> <write-op> <read-op> [k=v ...] [--find <field>=<value>]
  How a write's call proves it landed: after the write is sent and accepted (or may have run), the
  call runs <read-op> once with these args (a read, never a second send). Finding it makes the
  call's write "applied"; not finding it changes nothing (the site may show it later). A value may
  be {param}, filled from the write's args: list={list}. --find title={title}: an item of the read's
  result whose title equals the write's; without --find, any data counts. Use something only this
  write makes (a title the caller chose, an id), or an older item can pass for it. Replaces the op's
  readback; remove one by editing the spec.`,
  sites: `api-anything sites
  Lists known sites (user specs in ~/.api-anything/sites win over bundled ones).`,
  ops: `api-anything ops <site> [<op> --schema | --openapi [--out <file>] [--url <server>]]
  Lists a site's operations and params (with each param's format), and the site's notes: caveats,
  arg formats and login advice from <site>.md beside its spec.
  <op> --schema prints its portable contract: params as JSON Schema, output hints, and links.
  --openapi writes an OpenAPI 3.1 document for the site's read operations: one path per op whose
  request body carries its args and whose answer is the call result. servers[0].url is --url (default
  http://127.0.0.1:8787), where api-anything serve answers, so a client generated from the document
  still goes through the tiers, repairs and session. The document does not include the bearer token.
  No request is sent. Unknown output types stay unknown; values are never coerced.`,
  heal: `api-anything heal <site> <op> [k=v ...]
  Forces a heal (rescan, then recapture) even when the op is marked stale. Reads only.`,
  heals: `api-anything heals [site]
  Lists the last 20 heals and reverts (of one site, or all), newest first: when, which op, how (rescan,
  recapture, revert) and what changed in its request template, one line each, with {param} and
  cookie:/session: refs in place of values. A call that heals says the same in its heal field.`,
  status: `api-anything status [site]
  What this machine knows of each op's health, from local files only (nothing is sent): a site's
  cool-down, an op's stale mark, the tier calls start at (remembered) beside the op's own (minTier),
  its last heal, its last verify outcome, its writes of the last 24 h by what each did, and from the
  call log (calls.jsonl, 30 days kept) the calls of the last 24 h and 7 days: count, ok rate, tiers,
  heals, median ms, and the last call's class. degraded: the last 24 h ran at a higher tier, or with
  an ok rate 20 points lower, than the 6 days before. problems lists each one with its next step,
  session_expired and session_expiring among them: a stored sign-in the site's operations need.
  Without a site: every site with something on record here.`,
  stats: `api-anything stats [--days n] [--card]
  What this machine's calls did, from the local call log only (nothing is sent): calls, okRate, sent
  (calls that sent a request), tiers (1 is plain HTTP, 2 and 3 use Chrome), plainHttp (share of sent
  calls at tier 1), sites, ops, topSites, medianMs (of sent calls), heals and writes. saved estimates
  the browser-agent time the calls stood in for: each ok call that sent a request counts as 2.5 s,
  less its own time (bench/ measured about 3.2 s a call on Google Flights, more on Goodreads); its
  assumption field says so. window.firstCall: the oldest call in the window.
  --days   the window, 1 to 30 (the log keeps 30 days); default 30
  --card   print a few plain lines to paste into a post instead of JSON`,
  revert: `api-anything revert <site> <op>
  Puts back the op as it was before its last heal (heals.jsonl keeps it), and logs the revert; run it
  again to take back the heal before that. Refused when the op has no heal to take back, or changed
  after it (learned again or edited). A pulled spec's copy keeps its shared record, and the op gets back
  the registry version it was. The next call sends the old request: if the site really changed, it
  drifts and may heal again, so learn the op again with add if the heal was wrong.`,
  export: `api-anything export <site> [--out <file>] [--keep-examples] [--force] [--strict-scan]
  Writes a shareable spec: examples and response shapes stripped, and refused if a live cookie or
  session value is inside. --keep-examples keeps param examples you confirmed are public (so verify works).
  --strict-scan also warns of leaves the scan lets through that may still be a credential: a copy of a
  live value under 6 characters, a number or a too-plain value under a credential-like name, text beside
  a param there. It names places and lengths, never values, and refuses nothing.`,
  client: `api-anything client <site> [--lang ts] [--out <file>]
  Writes a typed TypeScript module for the site's read operations, one function per op, with its
  args, result fields and an Operation \`<name>\` note when a name had to change. The functions
  import api-anything's call(), so the tiers, repairs and failure classes still apply; the file
  omits session values, saved examples and site notes and is checked for live credentials.
  The same spec writes the same bytes. Writes are left out. --lang defaults to ts.
  Without --out the module goes to stdout; with it, a JSON line names the file and read count.`,
  search: `api-anything search <words | domain | url>
  Finds sites someone already turned into operations: the shared registry and the specs on this
  machine, best match first, each op with its params and its status in the registry. Words match a
  site's name, its description and what its operations do and return ("book ratings"); a domain or a
  URL matches the sites whose operations use it (news.ycombinator.com). Each match says whether it is
  installed; pull one that is not. A match may list agent interfaces other installs reported for its
  domain (an MCP server, an OpenAPI document), which nothing checked are the site's own; a domain search
  finds a site that has only those. API_ANYTHING_REGISTRY overrides the registry's URL. Local-only
  (setup --local-only, API_ANYTHING_LOCAL_ONLY=1) searches this machine alone, and the answer says so.`,
  interface: `api-anything interface mcp|openapi <url>
  Tells the registry a site offers its own agent interface: an MCP server or an OpenAPI document, https
  on the site's own domain. Once installs on enough distinct networks said so, search lists it beside
  the site's operations, and a domain search finds a site that has only it. Signed with this install's
  key; nothing else is sent.`,
  pull: `api-anything pull <site>
  Fetches a site someone shared from the registry into ~/.api-anything/registry, so you can call it
  without learning it. Someone else wrote it: it is checked against the shared rules first, and its
  writes still need --allow-writes. Prints each op (method, hosts, write, login, status) and the
  warnings a human should read; a pull again names what changed. API_ANYTHING_REGISTRY overrides the
  registry's URL.`,
  publish: `api-anything publish <site> [op ...] [--yes] [--strict-scan]
  Shares the ops of a site you learned (all of them, or the ones named) with the registry, so others
  can call them instead of learning the site again. Without --yes it only previews: exactly what each
  upload sends, what was stripped, the warnings, and what may be yours (an email, an account id, a
  literal typed into the page). The param examples are sent: they must be values anyone may see. It
  refuses an op holding a live cookie or session value, or failing its checks. --strict-scan adds what
  export --strict-scan warns of, to the warnings and, with --yes, to each op's outcome (borderline).
  --yes sends them, signed with this install's key; an op that needed a login or writes is reviewed
  before others get it.`,
  mcp: `api-anything mcp [--allow-writes] [--sites a,b] [--files-dir <dir>] [--wait <duration>] [--print-config [--pin]] [--no-learn]
  Serves list_sites, find_sites, list_operations, call_operation, call_batch, get_result, get_job, site_status, login and learn_site over
  stdio MCP, and call_write_operation with --allow-writes. list_operations and call_operation pull a
  shared site an agent asks for, with its reads only: its writes need a human's api-anything pull. Its
  login only refreshes a session a human imported here. A call still running after about 25 s answers
  class pending with a job, which get_job waits for. With sharing on, it reports how calls went; with
  verification on too (setup --verify), an idle server checks a few new shared operations a day, over
  plain HTTP with no cookies. learn_site
  learns a read (as learn does); writes are learned here with add --write.
  --sites a,b     also serve each operation of these sites as a tool of its own (goodreads__searchBooks),
                  with its args' JSON Schema: no list_operations step first. Costs tokens per op
  --files-dir <dir>  where reads that answer a file save it (or API_ANYTHING_FILES_DIR). No tool takes a
                  directory; without one here, such a read answers the file's metadata only
  --wait          how long a call runs before it answers with a job, and how long get_job waits
                  (default 25s). A shorter one, such as 10s, suits a client whose tool calls time out
                  sooner: the job comes back in time, and the call keeps running
  --print-config  print the command or config entry that adds this server to Claude Code, Codex,
                  Gemini CLI, VS Code, Cursor and Claude Desktop, with absolute paths and the other
                  flags given, instead of serving
  --pin           with --print-config: the npx form pinned to this version (api-anything@<version>)
  --no-learn      hide learn_site`,
  serve: `api-anything serve [--host 127.0.0.1] [--port 8787] [--allow-writes] [--sites a,b] [--files-dir <dir>] [--no-learn] [--cors <origin>]... [--public-url <url>] [--max-concurrent 8] [--wait <duration>] [--print-config]
  Serves the MCP tools over HTTP, for clients that cannot start a process (n8n, Make, Zapier, Dify,
  Postman, a custom GPT, any HTTP client): MCP over Streamable HTTP at /mcp, JSON endpoints under /v1
  that answer as the library's call() does (data as records), and an OpenAPI 3.1 document at
  /openapi.json with one path per installed read.
  Prints one JSON line once listening ({ok, version, url, mcp, openapi, tokenFile}), then logs to
  stderr. Every request but GET /v1/health needs Authorization: Bearer <token>: API_ANYTHING_TOKEN,
  else the token in ~/.api-anything/serve-token, made on first start. A request from a browser page
  (an Origin header) is refused unless its origin is listed with --cors. docs/SERVE.md has examples.
  --host        the address to listen on; default 127.0.0.1. Anything but loopback lets other
                machines try the token: it warns
  --port        default 8787; 0 picks a free port
  --allow-writes  serve POST /v1/write/{site}/{op} and call_write_operation
  --sites a,b   MCP: each op of these sites as a tool of its own; OpenAPI: per-op paths for these
                sites only (default every installed site, at most 300 paths)
  --files-dir <dir>  where reads that answer a file save it, on this machine (or
                API_ANYTHING_FILES_DIR). No request can name one
  --no-learn    hide POST /v1/learn and learn_site
  --cors        a browser origin allowed to call (https://app.example.com); repeat for more
  --public-url  the address a tunnel or proxy gives this server: its Host is accepted, and the
                OpenAPI document names it as the server
  --max-concurrent  calls running at once over REST and MCP together (default 8; a batch takes one
                per call it runs at once); one more is answered at once with 429, class rate
  --wait        how long a call runs before it answers with a job, and how long GET /v1/jobs/<id>
                and get_job wait (default 25s)
  --print-config  print curl, MCP-over-HTTP and n8n examples instead of serving`,
  setup: `api-anything setup [--agents <list> | --agents all] [--yes | --no-share] [--verify | --no-verify] [--local-only | --no-local-only] [--pin] [--share-only] [--dry-run]
  Connects the MCP server (found with npx at each start) to the agents you choose: Claude Code, Codex,
  Cursor, Claude Desktop, Hermes, Gemini CLI, VS Code, OpenCode. On a terminal with no --agents it lists the
  agents found and asks once which to connect (Enter = all of them). Hermes, an always-on gateway, is
  never in that list: name it with --agents hermes. With no terminal and no --agents it connects
  none, and prints the command that connects each agent found. Installs the skill for Claude Code
  (~/.claude/skills), for Hermes (~/.hermes/skills) and for Codex, Cursor, Gemini CLI and VS Code
  (~/.agents/skills), and for OpenCode (~/.config/opencode/skills). Claude Desktop takes skills
  only by upload. Checks for a Chromium browser, makes this install's key, and asks whether
  to help build the shared catalog (Enter = yes), then, after a
  yes, whether an idle server may test new shared operations from your network (Enter = no). Other
  entries in an agent's config are never changed; a file is backed up to <file>.bak-api-anything
  before its first edit. Running it again only moves an entry an older setup wrote to the present form
  (npx no longer stays running beside the server), keeping its env and pin. Afterwards, any command (the MCP server
  included) updates a skill copy setup installed when a newer api-anything runs, unless the copy was edited.
  --agents       connect these agents only, found or not (claude-code,codex,cursor,claude-desktop,hermes,
                 gemini,vscode,opencode). all: every one found but Hermes (all,hermes adds it)
  --yes          share: answer the sharing question yes without asking
  --no-share     do not share or report; answer it no (verification goes off too)
  --verify       let an idle MCP server test up to 20 new shared operations a day from your network,
                 with no cookies, on public https hosts only. Needs sharing on
  --no-verify    no background verification (the default)
  --local-only   send nothing to the shared catalog: no search, pull, reports, verification, sharing or
                 publish. API_ANYTHING_LOCAL_ONLY=1 does the same for one environment
  --no-local-only  reach the catalog again
  --pin          write api-anything@<this version> into each config instead of the newest release; run
                 it again from a newer version to move the pin
  --share-only   record --yes/--no-share, --verify/--no-verify and --local-only/--no-local-only and nothing
                 else: no agent, skill or key is touched. learn_site asks the sharing question the first
                 time something could be shared; this records the answer given in chat, and changes it later
  --dry-run      print what would change, and change nothing`,
  learn: `api-anything learn <trigger> --args k=v --args2 k=v --args3 k=v [--site s] [--op o] [--intent text] [options]
  Learns a read in one step and returns the answer to --args (as MCP learn_site does): runs the page with
  --args and --args2, picks the request carrying them and the fields from the first run's outline, saves
  the op with --args2 as its example, calls it with --args3 (kept as the op's check) and once with no
  cookies, then shares it when sharing is on and it is public. A login op is shared only on your yes.
  First, when the registry has a read for the same page on that domain, it calls that with --args and
  answers with reused: no browser, nothing learned (--fresh, a recipe or --from learns anyway).
  <trigger>   page URL with {param} placeholders, e.g. https://site.com/search?q={q}
  --args      the values you want the answer for
  --args2     another real value of the same kind (the op's shared example)
  --args3     a third, different from both (the holdout check)
  --from <id> --from2 <id>   learn again from an earlier learn's captures, with no browser
  --fresh     learn the page even when a shared op answers for it (its data was not what you wanted)
  --pick-request <n>, --extract, --pick, --html, --embedded   choose the request and the recipe (see add)
  --response-file  the answer is a file: data is its name and type, and call --files-dir saves it (see add)
  --steps <json>  UI steps after load, as add's ({param} filled): a click on "Show more" loads page 2
  --paging <param>[=<path>]  the list pages (see add). Without it, a list both runs load two pages of
              is learned with the paging they show; a cursor param is then the op's own, never in --args.
              Numbered pages without a cursor: put the page in --args, --args2 and --args3, and --paging page
  Output: data, signature, chosen and alternatives (request and recipe), proof, shared; or data and reused.
  paging, nextPage and hasMore: a list learned with its paging, and how to ask for the page after data.`,
};

/** The command list `api-anything` and `--help` print. */
export const usage = (version: string) =>
  `api-anything ${version}: turn a website into operations an agent can call.

  api-anything setup [--agents claude-code,...] [--yes | --no-share] [--verify] [--local-only] [--pin] [--dry-run]
  api-anything learn <url-template> --args k=v --args2 k=v --args3 k=v
  api-anything login <site|url> [--profile ... | --window | --cookies <file>]
  api-anything logout <site> | sessions [site]
  api-anything capture <url> [--steps ...]
  api-anything add <site> <op> (--trigger <url-template> | --har <file>) --example k=v [--example2 k=v] [--write]
  api-anything call <site> <op> [k=v ...] [--file name=@path] [--allow-writes]
  api-anything resolve <url> | call <url>
  api-anything batch [--input <file> | -] [--concurrency 1..4] [--limit 1..200]
  api-anything result <resultId> [--offset n] [--where <cond>] [--fields a,b] [--max-chars n] [--format csv|tsv|jsonl] [--out <file>]
  api-anything run <program> [k=v ...] [--new] [--out <file>] | programs [<name>] [--remove]
  api-anything inspect <captureId> [<requestId>]
  api-anything context "<words | domain | url>" [--budget n] [--site s]
  api-anything search <words|domain> | pull <site> | publish <site> [--yes]
  api-anything interface mcp|openapi <url>
  api-anything check <site> <op> [k=v ...] --expect result|empty|input
  api-anything readback <site> <write-op> <read-op> [k=v ...] [--find field=value]
  api-anything verify [site ...] [--user] [--strict] | sites | ops <site> [<op> --schema | --openapi] | heal <site> <op> | export <site>
  api-anything client <site> [--lang ts] [--out <file>]
  api-anything heals [site] | revert <site> <op> | status [site]
  api-anything stats [--days n] [--card]
  api-anything mcp [--allow-writes] [--sites a,b] [--print-config]
  api-anything serve [--host 127.0.0.1] [--port 8787] [--allow-writes] [--cors <origin>]

api-anything <command> --help for details. Data lives in ~/.api-anything (API_ANYTHING_HOME overrides).`;
