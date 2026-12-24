No account is needed. `company` is the slug in a SmartRecruiters career or job URL.

- `searchJobs` covers the whole board, newest first, up to 100 at a time: add `limit` to `offset` for the next page,
  and use `countJobs` with the same filters for the total. `q` searches the whole text, so it matches far more
  jobs than those with the word in the title.
- An unknown company answers an empty list, not an error. Some companies keep an old empty account here and
  hire elsewhere, so an empty list does not mean that a company has no jobs.
- `city` must be spelled as the jobs spell it. `country` is a lower-case two-letter code.
- `getJobDetails` gives the posting date, level and every text as HTML. Pay is given only when the company wrote it
  in the text. `getJob` reads the public page as plain text, where paragraphs can run together, and has no date.
- `listJobs` reads only what the career page shows first. Prefer `searchJobs`.
- No application operations are included.

## Maintainer notes

Updated 2026-12-24, logged out: `verify` passed 18 of 18 from an empty home, tier 1. Added `searchJobs`, `countJobs`,
`getJobDetails` and `listDepartments` on SmartRecruiters' public posting API,
`api.smartrecruiters.com/v1/companies/<company>/postings`. Version1's board: 169 jobs, 67 for "engineer", 46 in
`ie`, 38 in Dublin, 50 since 2026-12-10, so each filter is read. Version1 `744000168896429` has the title, place and
date its public page shows. BoschGroup had 4,426 jobs. Visa answers 0.

Before that:

Verified 2026-11-01, logged out. Final verification passed five cases at tier 1.
Each operation's first call from a separate empty home also used tier 1.

| op | learning examples | held-out comparison |
|---|---|---|
| `listJobs` | Version1, Xplor | Public Storage's six initial-page titles and URLs matched its career page. |
| `getJob` | Version1 `744000154491789`, Xplor `744000155454339` | Public Storage `744000158380327`: title, full-time status and description matched the live posting. |

The operations GET the server-rendered documents on `careers.smartrecruiters.com`
and `jobs.smartrecruiters.com`, respectively. These are different hosts under the same
registrable domain; the spec uses no off-site API. No request to
`api.smartrecruiters.com` appeared in the captured career page, so it was not used.
The board groups results and loads additional groups and jobs separately; this recipe
cannot join group headings to jobs or enumerate subsequent groups. The captured pages
also sent their own analytics and challenge requests, none part of the operations.
