No account is needed. The Federal Register publishes federal rules, proposed rules, notices and
presidential documents. For legal purposes, consult the official edition published by the Government
Publishing Office and applicable subsequent amendments. This is not legal advice.

- `search` filters combine, and each may stand alone: `docketId=BOEM-2023-0005` follows one rulemaking,
  and `commentsOpenOn` set to today finds open comment periods. A search that matches nothing answers
  `input` with "no results for these args". Totals stop at 10000: narrow by date.
- `agency` takes the slug from `listAgencies`. A parent agency includes its offices' documents.
- `getDocumentRecord` gives effective date, comment deadline, dockets, RINs and CFR parts as fields.
  `getDocument` reads the page: `dates` is its own sentence, and `cfr` and `docket` hold at most four
  entries each. `textUrl` is the full text.
- `commentCount` and `regulationsGovDocument` come from regulations.gov and may be absent.
- `listPublicInspection` shows what will be published next. It is empty on some days.
- `agencyDocuments` returns the agency page's ten most recent documents, with dates as MM/DD/YYYY.

## Maintainer notes

2026-12-24, logged out, tier 1. `verify federalregister` passed from a fresh home. `search` moved from the
site's HTML to its public API (`GET /api/v1/documents.json`), with the same name, argument and fields;
`publicationDate` is now YYYY-MM-DD, and `term` is optional. The HTML search shows at most 200 results
whatever page is asked, and the site sends clients it does not know to a "Request Access" page that
points to the API.

- Compared: "drone" finds 533 documents, 107 of them proposed rules; FAA rules on drones in 2024 and
  2025 are 4, the same numbers the search page listed. Held-out 2024-08791 matched title, effective date
  2024-07-15, docket BOEM-2023-0005, RIN 1010-AE04 and both CFR parts.
- With no match the API answers `{"count":0}` without `results`, so the engine reads a missing list and
  answers `input`, not an empty list. A page past the last one does answer an empty list.
- Empty filter values are ignored by the API.
- Earlier work, 2026-11-01: `getDocument` follows `/d/<number>` to the document's page, and
  `agencyDocuments` reads `/agencies/<slug>`. Both were learned from two documents or agencies each and
  compared with a third.
