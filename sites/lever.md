No account is needed. Covers any company whose careers page is a Lever board at
`jobs.lever.co/<company>`; `company` is that slug.

- `listJobs` without filters returns every open posting in one answer. On a board of a few hundred it takes
  several seconds, and a long answer is cut to fit: follow the result's continuation, or filter.
- `location`, `team`, `department` and `commitment` must be spelled exactly as the board spells them, so
  copy them from an unfiltered answer (`limit` 100 shows most). A value the board does not have returns an empty list.
  `location` matches a posting's main place; other places are in `allLocations`.
- `createdAt` is when the posting was made, in milliseconds since 1970. `workplaceType` is `onsite`,
  `hybrid`, `remote` or `unspecified`.
- `salaryRange` (`min`, `max`, `currency`, `interval`) is there only when the company posts one.
- In `getJob`, `description` and `additional` are plain text; `sections` is a list of
  `{text, content}`, where `text` is a heading ("Responsibilities") and `content` is HTML `<li>` items.
- A company with no Lever board answers `input` (404), as does a closed or unknown posting.
- Boards on Lever's EU instance (`jobs.eu.lever.co/<company>`) are not covered.

## Maintainer notes

Updated 2026-12-24, logged out: `verify` passed 7 of 7 from an empty home, tier 1. `listJobs` gained the filters
of Lever's documented postings API (`location`, `team`, `department`, `commitment`, `limit`, `skip`) and
`salaryRange`. Compared with the board pages: zoox 286 postings on both; palantir with London, Dev and
Internship set, 4 on both. Each filter alone changes the count.

Before that, on 2026-12-23:

Verified 2026-12-23, logged out. `api-anything verify lever` passed all 5 cases at tier 1.

| op | learned with | unseen call | tier |
|---|---|---|---|
| `listJobs` | `spotify` (89 postings), `palantir` | `zoox`: 227 postings, ~10 s | 1 |
| `getJob` | `spotify/2a55d6c9-...`, `palantir/6ed76ce8-...` | `zoox/e8a190f0-7a89-4c11-a6a0-452ff6234749`: with salary range | 1 (~0.4 s) |

The board page `jobs.lever.co/<company>` is server-rendered, but its markup puts the team in a
group heading above each posting, out of reach of a per-item HTML recipe. Both ops use Lever's
documented public postings API instead (`api.lever.co/v0/postings/<company>?mode=json` and
`.../<company>/<postingId>`), loaded directly as the trigger; no cookie, key or rotating id.
`getJob`'s `extract` was removed by hand after `add` (it suggested `lists`): the op returns the
whole posting object.

A company can empty its board (Spotify's, the first example, was empty by December 2026) or have no
departments (Palantir's), so `department` is optional. The `getJob` example is a Palantir posting from
2009 and its check a standing general application at Veeva. When one closes, `verify` fails with `input`:
replace it with a long-open posting from `listJobs company=palantir`.
