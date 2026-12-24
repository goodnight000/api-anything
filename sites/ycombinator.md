No account is needed. `company` is the last part of `ycombinator.com/companies/<company>`; `searchCompanies` returns it as `slug`.

- `searchCompanies` covers every company YC has funded, 50 a page; `page` starts at 0. `filters` takes conditions joined by
  `AND`, with text in double quotes: `batch:"Winter 2024"`, `industries:"Fintech"`, `regions:"Europe"`, `status:"Active"`,
  `isHiring:true`, `top_company:true`, `team_size > 50`. A misspelled value finds nothing.
- To find jobs: `searchCompanies` with `isHiring:true`, then `listCompanyJobs`, which is complete for that company.
  `listJobsByRole` and `listJobsByPlace` are only the site's selection of up to 50, and cannot be combined. Jobs listed for a
  place can also name other places: read `location`.
- `salary` and `equity` are text and empty when the startup publishes none. `postedAgo` is in words ("24 days"); the site
  gives no exact date. An old job can still be listed, so look at `companyActiveAgo`.
- `getJob` takes `company` and `job`, both from a job list.
- The first `searchCompanies` opens the directory page once in Chrome to get the site's daily search key. The rest is
  plain HTTP.

## Maintainer notes

Verified 2026-12-24, logged out: `verify` passed 17 of 17 from an empty home, tier 1.

| op | reads |
|---|---|
| `searchCompanies` | the directory page's own Algolia query, with the key from the page as a session value; it is valid about a day and only for public data |
| the rest | the JSON in the page's `data-page` attribute |

Compared with the pages: Airbnb (Winter 2009, San Francisco, founded 2008, 6,132 people), Cityfurnish's 13 jobs, and the
Full Stack Engineer job (₹800K - ₹2M INR, 3+ years). Two filters on "robotics" returned only Winter 2024 companies that hire.

The address `/jobs/role/<role>/<place>` exists, but for New York the site answered the same 50 jobs for every role, so the two are
separate operations. Hiring managers and founders' profiles, pictures and links are left out on purpose.
`boldvoice/vqMgV88` has been listed for five years, which makes it a lasting check.
