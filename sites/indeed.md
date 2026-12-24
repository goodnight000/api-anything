No account is needed. Covers indeed.com, the United States site, in English.

- `searchJobs` gives Indeed's first page only, about 15 to 26 jobs: Indeed asks for a sign-in on page 2. To see more, split
  the search: by place, by `jt`, by `fromage` (days), or with `sort=date`. `countJobs` takes the same filters and says how
  many there are, so you can tell when a search is narrow enough.
- Both open a page in a browser, so a call takes 5 to 10 seconds and needs Chrome. Leave a few seconds between calls.
- `salary` is the text Indeed shows; `payMin` and `payMax` are the same numbers with `payPeriod` (`YEARLY`, `HOURLY`).
  A job with no public pay has none of them. `publishedAt` is milliseconds since 1970; `posted` is Indeed's own wording
  and can be much later (a job shown as "16 days ago" had a `publishedAt` 23 months back): go by `posted` for how fresh it is.
- `sponsored` jobs are adverts, and can be from outside the place or the filters. `snippet` is HTML, only the first lines.
- The full description is not covered: Indeed sends an unknown visitor from a job page to its sign-in. Give the user
  `https://www.indeed.com/viewjob?jk=<jobKey>` to open.
- Words with no results at all answer `input` ("embedded data not found"), not an empty list. `countJobs` is the safer
  first call.
- `suggestPlaces` gives the spelling the `l` argument wants; `suggestSearches` gives common job titles.

## Maintainer notes

Verified 2026-12-24, logged out: `verify` passed 10 of 10 from an empty home; the two search operations at tier 3, the
suggestions at tier 1.

Both searches read what the results page embeds: `mosaic-provider-jobcards` for the cards and `_initialData` for the
counts. Compared with the page: nurse in Boston, first card US Veterans Health Administration, 3.8 from 13,043 reviews,
$90,747 to $192,945 a year, 8 days ago; page title "4,000 Nurse Jobs" against a total of 4,388. Python developer in Austin:
319 without filters, 24 for contract in the last 7 days, and no card of that search was older than 7 days.

What Indeed refuses from here: plain HTTP (403 "Security Check", Cloudflare), a fetch from inside its own page (tier 2, the
same challenge), page 2 (`start=10` redirects to `secure.indeed.com/auth`), `/viewjob` (redirects there with
`from=bot-detection-anonymous`), and `/cmp/<company>` (403 challenge). Only a normal page load of a first results page
passes, with no challenge shown. The optional filters are sent empty when not given, as the site's own form does, so
that the page a browser opens carries every argument.
