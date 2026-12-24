No account is needed. `company` is the slug in `apply.workable.com/<company>`, and
`shortcode` is the code in the posting's `/j/<shortcode>/` URL. Postings can close.

- One company: `listJobs` gives the whole board with dates (`postedFrom`, `postedTo` keep a window).
  `searchCompanyJobs` searches it 10 at a time. Copy `locations` from `listFilters`; a list argument is JSON, such as
  `["remote"]`. Departments cannot be filtered: read `department` in the rows.
- In `listJobs` a remote job can have an empty `city`.
- All companies: `searchJobs` gives the first 20 matches only, and `countSearchedJobs` the total. Narrow by `location`,
  `workplace`, `employmentType` or `postedWithinDays` to see the rest. Its `id` goes to `getSearchedJob`,
  not to `getJob`.
- The search across companies has a low daily limit per network address. After a few dozen requests it answers `rate` for
  about 24 hours, for `searchJobs` and `countSearchedJobs`. Use them sparingly; for a known company use the board
  operations, which are on another host.
- `getSearchedJob` has `salaryFrom` and `salaryTo`, null when the company publishes no pay.
- `getJob` returns description, requirements and benefits as HTML. Fields such as employment type or benefits can be
  absent or empty.
- There are no application operations.

## Maintainer notes

Updated 2026-12-24, logged out: `verify` passed 23 of 23 from an empty home, tier 1. REEDS has 52 jobs in both
`listJobs` and the total of the board's own search. Python jobs across companies: 7,619, of which 28 in Berlin, 4
of those remote and 3 in the last 30 days, so each filter is read.

Later that day, after a few dozen requests, `jobs.workable.com` answered HTTP 429 with a Retry-After of 86,038 seconds, so its
three operations could not be run again after the commit. The board operations on `apply.workable.com` still passed.

`searchCompanyJobs` is the board page's own `POST /api/v3/accounts/<company>/jobs`, a search that changes nothing.
Its department filter takes internal numbers that no public answer lists. `searchJobs` has a
`nextPageToken`, but the site refuses an empty `pageToken`, which is what the engine sends for the first page of a cursor
list, and `limit` is at most 20. So it stays at the first 20.

Before that:

Verified 2026-11-01, logged out. The final spec passed `verify workable` with two cases,
both tier 1. The first call from an empty home also used tier 1.

| op | learning examples | held-out comparison |
|---|---|---|
| `getJob` | REEDS `A88C321C31`, Thrive `FCAAE7F7E9` | Human Intelligence `C8A97F7C66` (the held-out case until 2026-12-04) |

By 2026-12-04 the Human Intelligence posting `C8A97F7C66` answered HTTP 404 and its board
listed no jobs, so the example now uses the held-out REEDS posting, which still returned its
title, Newark location, requirements and benefits at tier 1. The request and recipe are
unchanged.

The posting page requests `GET /api/v2/accounts/<company>/jobs/<shortcode>` on
`apply.workable.com`. The page also requests application form metadata; the operation does
not use it and no application was started. The page may send its own analytics or challenge
requests, which are not part of this operation.
