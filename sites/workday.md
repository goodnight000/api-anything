No account is needed. Take three things from a company's Workday careers address,
`https://<tenant>.<data centre>.myworkdayjobs.com/en-US/<site>`: the `tenant`, the `site` (case matters), and the data
centre, which picks the operation:

| address has | operations |
|---|---|
| `wd5` | `searchJobs`, `listFilters`, `getPosting` |
| `wd1`, `wd3`, `wd12` | the same names ending in `Wd1`, `Wd3`, `Wd12` |

Other data centres (such as `wd10`, `wd103`) are not covered. A wrong tenant, site or data centre answers HTTP 422.

- Search returns 20 at a time: raise `offset` by 20. `listFilters` gives the total for the same words and filters.
  Workday counts and pages no further than 2,000 jobs: when the total says 2000, add words or filters.
- `filters` is JSON such as `{"jobFamilyGroup":["<id>"]}`. Parameter names and ids differ per company; both are in
  `listFilters`, where locations can sit one level deeper under `values`.
- `postedOn` in a search is relative ("Posted 3 Days Ago", "Posted 30+ Days Ago"). `getPosting` has the date in
  `startDate`. A location such as "5 Locations" is spelled out there too.
- Pay is in `description` (HTML) when the company publishes it.
- `getJob` reads only Workday's own openings, as metadata without the description. Use `getPosting` for all else.
- Nothing here applies for a job or opens an account.

## Maintainer notes

Updated 2026-12-24, logged out: `verify` passed 42 of 42 from an empty home; the twelve new operations at tier 1, `getJob`
at tier 2 (a Cloudflare challenge at tier 1 from this machine). The new operations use
`<data centre>.myworkdaysite.com`, Workday's other public careers host, which takes the tenant in the path and answers for
the tenants of its own data centre, whether or not they publish on that host. That is how one operation serves every
company: a request's host cannot be a param. Checked tenants: nvidia, target, adobe (wd5), mastercard, paypal (wd1),
astrazeneca, novartis, sanofi (wd3), salesforce, capitalone (wd12). NVIDIA
`Senior-Compiler-Engineer--Network-Programmability_JR2030091`: title, Santa Clara and 2026-11-25 equal the JSON-LD on
`nvidia.wd5.myworkdayjobs.com`. The one-filter checks answered the count the filter list gives.

Past offset 2,000 Workday answers its first page again (target), so `offset` stops at 1980.

`getPosting` leaves out the middle of the address (`/job/<place>/<job>`); the site accepts that. The examples are postings from
deep in each list; replace a closed one with a late page of `searchJobs`.

Before that, for `getJob`:

Qualified signed out on 2026-10-26 UTC. Two genuine frontend captures, `cmvpad1mq` and `cmvpadmig`, supplied the actual public CXS detail requests. Learning examples were the Warsaw technical-support manager role, requisition `JR-0110529`, and the London channel/reseller sales director role, requisition `JR-0110793`. They differ in title, location and requisition. The saved verification examples were `Technical-Consultant_JR-0110821`, `Web-Designer_JR-0110973` and `Digital-Project-Consultant_JR-0110941`, all linked by the genuine public catalog capture. All three postings had closed (HTTP 404) by 2026-11-26; they were replaced with `Senior-Technical-Consultant--Integrations---Higher-Education---Nonprofit_JR-0111391`, `Senior-AI-Engineer---Sana_JR-0107620` and `Customer-Success-Manager_JR-0111679` from the public job list, each of which answered `getJob` with data. The request and recipe are unchanged. From a datacenter address the first call met a Cloudflare challenge and answered at tier 2.

Held-out `Technical-Consultant_JR-0110821` returned Integration Consultant in Hong Kong. Ten identity and meaning comparisons matched the independently captured catalog and independently parsed public detail document. Public detail URL: `https://workday.wd5.myworkdayjobs.com/Workday/job/Hong-Kong/Technical-Consultant_JR-0110821`. Current-version verification passed all three cases at tier 1. Public-example export, fresh reuse from an initially empty home and final JSON-plus-notes shared vetting passed. The first requests from the verification and reuse homes sent no Cookie, Authorization or CSRF header. No private browser session was imported. The spec retains only a cookie reference for the optional captured CSRF header.

Source SEO `employmentType: OTHER` and `jobLocationType: TELECOMMUTE` do not replace the frontend's `timeType: Full Time` and `remoteType: Flex`. Frontend labels ground the returned fields. Authentication status was false in the public catalog, and the learning profile was initially empty with no login/import; anonymous cookies alone are not a signed-in user.

See `docs/research/discovery/workday-qualified-r1.md` and `workday-coordinator-finalize-r2.md` for capture IDs, exact requests, comparisons, qualification receipts and limits. Raw captures, response bodies and session state remain ignored. Third-party routes and field availability may change.

The `JR-0111391` example had closed (HTTP 404) by 2026-12-22. It was replaced with `Senior-Forward-Deployed-Engineer_JR-0112355`, one day old on the public job list on 2026-12-23.
