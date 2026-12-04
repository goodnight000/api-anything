# Changelog

Every release is on [npm](https://www.npmjs.com/package/api-anything). Live verification results
and the checks for earlier releases are in [docs/RELEASE-READINESS.md](docs/RELEASE-READINESS.md).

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

See [docs/RELEASE-READINESS.md](docs/RELEASE-READINESS.md) and the open live verification issue for
operations that currently fail from a cloud address (for example `youtube.getVideo`,
`booking.searchHotels`, `allrecipes.searchRecipes`).

## 0.5.0, 2026-11-22

See [docs/RELEASE-READINESS.md](docs/RELEASE-READINESS.md). Highlights: site traffic can go through
`API_ANYTHING_PROXY` at every tier, fewer repeated parsing steps on reads, and a set of security and
locking fixes.

## Earlier releases

0.4.0 is the first release the official MCP Registry can list. Older versions are on npm.
