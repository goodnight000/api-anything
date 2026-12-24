No account is needed. `role` and `location` are the words in Wellfound's own addresses: `wellfound.com/role/l/designer/new-york`.

- Results are grouped by company. In `jobs`, each entry is one job's line as the page shows it: title, contract, pay when
  published, place and age (shown twice). `jobUrls` is in the same order; its last part goes to `getJob`.
- Call `countJobs` first. It gives the number of jobs, companies and pages, and answers `input` for a role Wellfound does not
  have. `searchJobs` does not notice that: the site then shows every job of the place.
- Some jobs are years old and still listed. Read the age, or `datePosted` in `getJob`, before recommending one.
- `salaryMin` and `salaryMax` in `getJob` come from a field the site calls an estimate, and can be there when the job page itself
  names no pay. Say so when you quote them.
- `getCompany` gives `totalRaisedUsd` and `openJobs`; `companySize` is a band such as `SIZE_11_50`. Team members are not
  returned. A list of all jobs of one company is not covered.
- Nothing here applies for a job.

## Maintainer notes

Verified 2026-12-24, logged out: `verify` passed 15 of 15 from an empty home, tier 1.

| op | reads |
|---|---|
| `searchJobs`, `searchRemoteJobs` | the company cards of the server-rendered page |
| `countJobs` | the search result object in `__NEXT_DATA__` |
| `getJob` | the JobPosting JSON-LD |
| `getCompany` | the page's first `Startup:<id>` object, which is the page's own company |

Compared with the pages: data scientist in London, 8 companies and 9 jobs in both the list and the count; Airbnb, 5000+ people and
$13.8B raised; Petual's Software Engineer, posted 2026-12-21. Designer in New York: pages 1 and 2 share 3 of 27 jobs, as on the site.

`/company/<company>/jobs` was tried and left out: for Ramp it held only "Recommended Jobs At Similar Companies", which would
have read as Ramp's own jobs. An unknown role redirects to `/location/<location>`, so `countJobs` insists that the answer names a role.
