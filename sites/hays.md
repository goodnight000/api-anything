No account is needed. Covers hays.co.uk, the recruiter's United Kingdom site, only.

- `searchJobs` gives 10 jobs a page. Pass the result's `nextPage` as `pageToken` for more, with the same words and filters.
  `countJobs` takes the same filters and splits the total by contract kind, industry and place; its `JOB_CUSTOM_FIELD_` names
  are the site's own (`4` is the contract kind, `2` the industry, `3` the place).
- Write `location` as "Leeds, UK". Left out, it searches the whole country. `radius` is in miles.
- `pay` is the advertised text; `payMin` and `payMax` are the figures behind it, per `payUnit`, and can be 0 or missing.
  `jobType` is `P` permanent, `T` temporary, `C` contract. `published` and `closes` are dates.
- The employer is not named: Hays recruits for its clients.
- The first search and the first count each open the site once in Chrome for a guest session (about 10 seconds); later
  calls are plain HTTP.
- `getJob` takes the `job` value of a search, and returns metadata only: `jobReference` is the JOB- reference, `reference` the
  number in the address. The full text is at `https://www.hays.co.uk/job-detail/<job>`. A closed job answers `input`.
- A listed job can already be filled. Nothing here applies for a job.

## Maintainer notes

Updated 2026-12-24, logged out: `verify` passed 8 of 8 from an empty home. Added `searchJobs` and `countJobs`, the results page's own
`POST mapi.hays.com/.../getCombinedJobs`, a search that changes nothing. It needs a guest bearer token and the session id that token
was issued for; the page makes both for every visitor, and the spec holds only references to them. `x-auth` is one
constant, the same in two separate visits, and is listed as public.

Accountant in Leeds: 69 jobs, as in the page's own answer; 60 permanent and 9 temporary; 271 within 50 miles; 1,302 with no
place. Consultants' names, emails and phone numbers are in the site's answer and are left out on purpose.

Before that, for `getJob`:

Qualification date: 2026-10-26 UTC. Sources and exact arguments, capture IDs, independent held-out comparison and receipt hashes are recorded in `docs/research/discovery/hays-qualified-r2.md`. The two retained genuine frontend document captures were made with the unchanged exact-document helper. It allowed only the exact GET, aborted other requests and used a 15-second navigation bound. This is SSR document evidence, not proof of a fully hydrated GUI.

The operation reads JobPosting JSON-LD and selects only the safe metadata fields. Contact, recruiter, people, application/profile, CV, description, salary and street-address fields are excluded. The first training page's structured salary period conflicted with unestablished advertised pay-period semantics, so salary is excluded entirely.

Official sources advertise an applicant app, employer ATS/VMS integration and internal consultant tooling. The source screen did not establish a public anonymous jobs API, MCP or feed contract; it does not prove their absence. No login, everyday browser cookie import or website write was used. Parent receipt audit and focused registry check are required before integration.

The Derbyshire quantity-surveyor example and the Oxford software-engineer check answered HTTP 410 by 2026-11-26 (closed postings). They were replaced with two current postings from the site's own job search, `quantity-surveyor-glasgow_4842339` and `graduate-embedded-software-engineer-(c-python)-southampton_4843505` (which keeps literal parentheses covered), both answering `getJob` at tier 1. The request and recipe are unchanged.
