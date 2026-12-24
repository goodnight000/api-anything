No account is needed. This is not legal advice; coverage varies by court and may be incomplete.
Consult the court and current authoritative sources before relying on a result.

- Follow a case: `searchOpinions` returns `id` for `getOpinion` and `citesId` for
  `listCitingOpinions`, the later opinions that cite it. `citedByCount` can also count opinions the
  site groups with it. `snippet` is a search excerpt.
- `getOpinion` returns one entry in `texts` per opinion, in the order of `opinions` (lead, concurrence,
  dissent). Texts are long: the first answer is cut, and the rest is read from the stored result.
- Follow a lawsuit: `searchDockets` returns `docketId` for `getDocket` and `listDocketEntries`. In an
  entry, `description` is the court's full text. When the court sent only a title it is in
  `shortDescriptions`, one per document. `documentUrls` are the PDFs already public in RECAP; other
  documents are only on PACER. `entry` can be missing for unnumbered minute orders.
- Case names in search results end with the court and year. Parties and attorneys are left out.
- Lists page by 20 (dockets by up to about 100 entries). `countResults` gives a search's total.
- The site challenges plain HTTP, so calls run in the browser: about 5 s for the first, 2 s after.
  Keep call volume low.

## Maintainer notes

2026-12-24, logged out. `verify courtlistener` passed at tiers 2 and 3 from a fresh home. Seven ops, all
from server-rendered pages; `searchOpinions` kept its name, argument and fields and gained filters,
order, paging, status, docket number and citation count.

- Compared with the page: `"fair use"`, scotus, 2015 to 2020, most cited first gives 4 results, first
  U.S. Patent & Trademark Office v. Booking.com, 591 U.S. 549, cited by 121. `openai` finds 1,766
  dockets. Held-out docket 67810584 (Authors Guild v. OpenAI) shows judge Stein, 26 pages, last filing
  2026-12-22, and entry 1607 first in newest order. Held-out opinion 107252 (Miranda v. Arizona)
  matched citations, docket 759, judges and its three opinions.
- Plain HTTP got search pages and one docket page, then AWS WAF's 202 challenge on opinions and on a
  second docket page. An ordinary Chrome passes it by itself.
- A search with no results: the page holds a sign-in dialog, which the classifier reads as a login wall
  before it looks at a recipe's `empty` selector. So `items` also matches the "had no results" heading,
  whose only field (`none`) is not picked, and the answer is an empty list.
- The REST API v4 answers 401 without a token. Opinion pages send a view-count POST by themselves.
- Earlier work, 2026-11-01: `/opinion/<id>/<any slug>/` shows the id's opinion.
