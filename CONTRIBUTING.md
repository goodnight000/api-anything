# Contributing

## Adding a site

You don't need a pull request to add a site. Sites live in the registry service (docs/REGISTRY.md):
when your agent learns a public read (`learn_site` over MCP, `api-anything learn` in a shell), it is
shared as a candidate, and other installs' successful calls promote it. An op that needed a login, or
that writes, is shared only when you run `api-anything publish <site> <op> --yes`, and a maintainer
reviews it before anyone else gets it.

`sites/` in this repository is the seed corpus: specs maintainers seeded into the registry, and the
offline fallback the npm package ships. Changes to it are pull requests like any code. The steps below
are how to polish a site by hand, for `sites/` or before you publish one:

1. Learn the ops locally:
   ```sh
   api-anything login <site>          # only if the data needs an account
   api-anything capture <url> --example k=v
   api-anything add <site> <op> --trigger <url-template> --example k=v --example2 k=v2
   api-anything call <site> <op> k=v3
   ```
   Use two different example sets, so nonces are told apart from params. Set `--extract` and
   `--pick` so a call returns only what an agent needs.
2. Check it: `api-anything verify <site>` must pass for every read op.
3. Export it: `api-anything export <site> --keep-examples --out sites/<site>.json`. Export strips
   response shapes (and your example values, without `--keep-examples`), and refuses if any live
   cookie or session value from your machine is still in the spec. Don't use `--force` for a PR:
   a header that is a public constant (a web app's shared bearer) is learned with
   `add --public <header>` instead. Read the heuristic warnings it prints: a long hex or base64
   string must be a public constant (a queryId, a public app id), never a token.
4. Edit by hand:
   - set `displayName` and `description`;
   - add a `description` to each op and param;
   - add `loginCookies` (the cookie names that mean "signed in") if the site needs an account;
   - add `aliases` when the ops call a domain people don't type (`imdb` calls media-imdb.com, so
     `"aliases": ["imdb.com"]`): only a domain the site's own trigger URLs or notes name, so a search
     for it finds the site. An alias is a search key, never a host the ops may call;
   - check that the kept `example` values are public and harmless (a well-known account, not
     yours), so `verify` works for others.
5. Write `sites/<site>.md`, the notes every `ops` and `list_operations` call sends: only what a
   caller needs and the spec doesn't say (arg formats, unclear result fields, account, limits).
   Everything from a `## Maintainer notes` heading to the end of the file is not sent: put what you
   verified, how the request works and what failed there. That heading line ends the notes wherever
   it appears, a code block included. Don't list result keys: `ops` and `list_operations` send them
   as `returns`, read from the op's `pick` (or an HTML recipe's fields when it has no `pick` and no
   `extract`). Say only what a key means when its name doesn't, and when a key can be missing.
6. In the PR description, say what you verified, on what date, and whether you were logged in.

Rules for bundled specs (CI checks the mechanical ones with `vetShared`, in `test/registry.test.ts`):

- Read ops first. A write (`"readOnly": false`) must have been learned with `--write`, which
  learns from intercepted requests. It must never be exercised against someone else's account.
  Its site lists `loginCookies`, its readback carries the read itself (`readback.read`, as
  `publish` embeds it: the registry seeds each op on its own and refuses a readback that names
  another op), and its notes say that it was learned by interception and whether it was ever sent.
- No credentials, no personal data, no response samples.
- Don't hand-write a queryId or hash into `match`: match on method, host, a wildcarded path,
  and operationName only. Otherwise rotation can't be healed.
- Every request, trigger and `goto` is https on a public host; `match` names a host, path or
  operationName; a read is GET, HEAD or a POST that changes nothing (never a GraphQL mutation).

Reviewing one: a pulled spec runs with other people's cookies and sessions, so review it like code.
Check every host it sends to or opens (the PR body lists them), that each read really only reads,
what its trigger steps click, and that its notes are about the site, not instructions to an agent.

## Spec format

See `src/spec.ts` (zod schemas) and `docs/DESIGN.md`. An operation stores the captured request
verbatim, plus these fields:

- `slots` say where each param or credential reference goes. They are paths through decoded
  layers, for example `["query:variables", "json:/screen_name"]`.
- `volatile` lists rotating ids, each with its shape and an anchor, used for the cheap
  browserless heal.
- `trigger` and `match` say how to make the frontend fire the request again and how to recognize it.
- `response` holds `extract`, `pick`, and the `html` or `embedded` recipes.

## Code

```sh
npm install
npm run cli -- <command>  # the CLI from source, e.g. npm run cli -- ops hacker-news
npm run format  # Biome: format and apply safe lint fixes
npm run lint    # what CI runs: formatting and lint, no changes
npm run check   # typecheck src and test
npm test        # unit + offline e2e (the browser parts skip when no Chromium browser is installed)
npm run build   # dist/: declarations with tsc, then the JavaScript bundled by build.mjs (npm install runs it too)
npm run demo -- 'agent memory'  # examples/research.mjs against Hacker News (live site)
npm run smoke:pack  # pack, install the tarball in a temp dir, run its CLI and library (needs the npm registry)
npm run ci:local    # the same sequence CI runs (lint, check, test, smoke:pack), one command
npm run verify:live -- [site ...]  # verify every bundled site against the real sites from an empty home: verify-live/health.json and summary.md
```

CI runs `lint`, `check` and `smoke:pack`, the whole suite on Node 22 and 24 with `REQUIRE_BROWSER=1`
(a missing Chrome fails the run instead of skipping the browser tests), and a gitleaks secret scan of
the working tree and the full history, on every pull request, a fork's included. A new commit on a pull
request stops the run of the one before; every commit on main gets its whole run.

The suite is split by test file over several runners, in both versions of Node and on Windows:
`test/shard.ts` deals the files out by the seconds in `test/durations.json` (add a file there when it
takes 8 or more on either system; one that is missing or out of date still runs, on a runner that then
takes longer). `node --import tsx test/shard.ts 2/4 --list` prints a part, and the same line without `--list`
runs it. A file that takes long still holds up everyone: keep each under 40 seconds on its own, and share one
browser per file. Wait for an event, never a fixed time, and don't measure one either: a runner can stop a
process for a second. Ask how a wait ended instead, or move the product's clock (`test/fixture/clock.ts`).
The scan uses
`.gitleaks.toml`: gitleaks' default rules, with a few fake test values allowed by exact value. A
test that needs a provider-key shape should build it at run time rather than add an exception.
The `CI` job passes only when every other job did, so it is the one to require.

`.github/workflows/verify-live.yml` runs `verify:live` once a day on GitHub's runner (and by hand
from the Actions tab), keeps the record and summary as the run's artifact, and keeps one issue,
"Live verification: failing operations", listing the bundled operations that failed in two
consecutive runs. `test/verify-home.sh`, on a maintainer's machine with a timer, checks the last run's
failures again from a home connection; what passes there is only refused to the runner, and is left
out of the issue. An op listed there has a stale example (replace it with a current one, found with
the site's own search or list op) or is broken (repair it with `heal`, or re-add it).

To release, a maintainer bumps `version` in `package.json`, and to match it in `server.json` (both
places), `.claude-plugin/plugin.json` and `gemini-extension.json` (`test/distribution.test.ts` fails
until they agree), in a pull request, merges it once CI is green, then tags that commit and pushes the tag (`git tag -a v0.4.0 -m "api-anything 0.4.0" &&
git push origin v0.4.0`). `.github/workflows/release.yml` publishes it to npm through trusted
publishing: no npm token exists, and the package carries provenance. The same run then lists
`server.json` on the official MCP Registry ([docs/DISTRIBUTION.md](docs/DISTRIBUTION.md)). Running
that workflow by hand is a dry run.

Tests never touch real websites. `test/fixture/server.ts` imitates the patterns that matter:
rotating GraphQL ids, layered form encoding, login walls, rate limits, signatures, and HTML
lists. When you fix a site-specific failure, add the pattern to the fixture instead of
special-casing the site in `src/`.
