No account is needed. This is the official publisher of US federal documents, and it carries the same bill
status data as congress.gov, updated about daily.

- Track a bill: `getBill` for where it stands, `listBillActions` for its history, `listBillVersions` for
  its texts and `listRelatedBills` for companions. For
  `https://www.congress.gov/bill/119th-congress/house-bill/1` pass `congress=119 type=hr number=1`.
- Bill status goes back to the 108th Congress (2003). `laws` holds the public law number once enacted.
- To find a bill by topic use `searchDocuments` with `collection:BILLS AND congress:119 AND <words>`. The
  `packageId` spells congress, type, number and version: BILLS-119hr1enr is H.R. 1, enrolled.
- `listBillActions` can hold one step twice, once from the chamber and once from the Library of Congress.
- `getBillText` can be very long; the rest is read from the stored result.
- Votes and member pages are not covered; `rollCall` links to the vote.

## Maintainer notes

2026-12-24, logged out, tier 1. `verify govinfo` passed 16 of 16 from a fresh home. Bill ops read the bulk XML
`/bulkdata/BILLSTATUS/<congress>/<type>/BILLSTATUS-<...>.xml` with HTML recipes (lower-case tag names);
`searchDocuments` posts to the site's own `/wssearch/search`, which only reads.

- Compared: H.R. 1 of the 119th Congress became Public Law 119-21 on 2025-07-04, with 59 actions, 29
  related bills and 6 texts. "collection:BILLS AND congress:119 AND drone" finds 213 bills.
- congress.gov itself shows a Cloudflare challenge that needs a click, in Chrome too, so it is not used.
  It is an alias, since this data answers its questions.
