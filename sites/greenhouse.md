No account is needed. `company` is the board name: the last part of `job-boards.greenhouse.io/<company>`,
or the `for=` value a company's own careers page loads its jobs with. Try the company's plain lower-case
name first (`stripe`, `airbnb`, `databricks`). A name with no board answers `input`.

- `listJobs` gives 50 jobs a page; `countJobs` takes the same filters and says how many jobs and pages
  there are. `keyword` searches the job text too, so a title need not hold the word. `departmentId`
  and `officeId` come from `listDepartments` and `listOffices`. An office at any depth of the
  `children` tree works, and a region covers the offices under it.
- `listAllJobs` gives the whole board in one answer, without departments. Use it for "what is new since a date"
  (`postedFrom`, `postedTo`) or to read every title. A big board is cut to fit; follow the result's
  continuation for the rest.
- `publishedAt` is when the job was first posted. `updatedAt` often changes for all jobs at once and
  says little.
- `getJobDetails` reads one job of any board. `getJob` is the older read: a one-element list with the
  description as plain text, only for boards that stay on `job-boards.greenhouse.io`. Prefer `getJobDetails`.
- `getJobDetails` returns `description` as HTML; `introduction` and `conclusion` hold the text the company
  puts on every job. `payRanges` is empty when the company publishes no pay. Some companies write the pay
  only in `description` or `conclusion`. A closed job answers `input`.
- There are no application operations.

## Maintainer notes

Verified 2026-12-24, logged out, from an empty home: 22 of 22 cases, all tier 1.

| op | request | compared with |
|---|---|---|
| `listJobs`, `countJobs` | `GET job-boards.greenhouse.io/embed/job_board?for=<company>` | Totals for stripe 724, figma 152, databricks 720 and airbnb 198 equal the public board API's `meta.total`. Page 2 and each filter change the rows; keyword + department + office together return the one job that all three allow. |
| `listAllJobs` | `GET boards-api.greenhouse.io/v1/boards/<company>/jobs` | Same totals; a date window excludes jobs outside it. |
| `getJob` | `GET job-boards.greenhouse.io/embed/job_app?for=<company>&token=<id>` | Anthropic 5514560008 (title, San Francisco, $210,000 to $260,000) against its hosted page and the board API. |

Until 2026-12-24 the list and the detail read `job-boards.greenhouse.io/<company>`, which redirects to the
company's own site for stripe, figma, databricks and airbnb. The embed pages are what those sites load, do
not redirect, and hold the same `window.__remixContext`. The embed page of some companies (stripe) shows
only the application form, so the description is read from the page's data, not its markup. That changed
`getJob`: it answers one object, not a list of one, and `description` is HTML. All earlier field names are kept.

A missing job redirects to the board (HTTP 200), so `getJob` answers `input` only while its own example
is open. The examples are old standing jobs; replace one that closes with the oldest from `listAllJobs`.
