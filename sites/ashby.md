No account is needed. `company` is the board slug in `jobs.ashbyhq.com/<company>`.
Postings change and may close.

- `listJobsDetailed` is the fullest list: posting date, department and team names, every location, pay and link.
  `postedFrom` and `postedTo` keep a date window. It downloads all descriptions first, so a board of
  several hundred jobs takes a few seconds.
- `listJobs` is the light list. It has no dates, and gives a `teamId` whose name is in `listTeams`.
- Both return the whole board without pages. Ashby has no server-side filter by place, team or department:
  choose from the answer. A long answer is cut to fit; follow the result's continuation.
- `compensation` is the company's own wording and can include equity; `salary` is the pay range alone. Both are
  null when no pay is published. Secondary locations are additional choices, not necessarily remote.
- `getJob` returns `descriptionHtml` as HTML. It has no posting date: take that from `listJobsDetailed`.
- No application operations are included.

## Maintainer notes

Updated 2026-12-24, logged out: `verify` passed 12 of 12 from an empty home, tier 1. Added `listJobsDetailed` (Ashby's
public `api.ashbyhq.com/posting-api/job-board/<company>`) and `listTeams` (the teams of the board query below).
Counts equal the board page's own data: openai 878, ramp 178, linear 30. Ramp
`b4cbb19e-8249-4339-8eac-20e3806d7999`: date 2026-12-23 and $268K to $409K equal the posting page's JSON-LD.
openai's detailed list is 15 MB before the recipe runs, about half the engine's response limit.

Before that:

Verified 2026-11-01, logged out. Final spec verification passed all five cases at tier 1;
each operation's first call from an empty home also used tier 1. Examples are public
postings and can close.

| op | learning examples | held-out comparison |
|---|---|---|
| `listJobs` | Linear and Notion | Ramp's Account Executive, London, OnSite matched its board capture. |
| `getJob` | Linear `6dd5500a-4bd4-4f57-ba09-7b07acefecf4`, Notion `11e56782-ee28-4025-ba0e-76222b0bfcea` | Ramp `1515fe6d-1d8e-475b-a5ee-cefe43e78cb7`: title, Sales department, London, FullTime and OnSite matched the posting page's embedded data. |

Both requests are the page's captured GraphQL query POSTs to `jobs.ashbyhq.com`:
`ApiJobBoardWithTeams` and `ApiJobPosting`. The latter query also reads blank application
form metadata as part of the site's original document, but the result recipe discards it;
no application was started or submitted. The board query returns team names separately
from postings, which the extraction recipe cannot join. Page resource requests and any
page-initiated analytics are not part of these operations.
An attempted HTML `h1` recipe on the posting document found no matching field in the raw
document; the embedded posting data and captured GraphQL response worked instead.
