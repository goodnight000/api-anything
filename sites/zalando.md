No account is needed. UK store, prices in GBP.

- Search in two steps: `searchArticles` returns only article numbers, in the order the page shows them. Pass the first few to
  `getByArticle` for name, brand, price and rating. Its `productPath` is what `getSizes`, `getReviews` and `getProduct` take.
- `brands`, `colors` and `sizes` take the codes from `searchFilters`, joined with a dot (`adidas-originals.puma`). An odd query
  returns a couple of popular products instead of nothing.
- `price` is the first size's price; sizes can differ, and that size is often sold out while others are not: read `getSizes`
  before saying a product is unavailable.
- `productPath` is the complete path segment of a product link, without its leading slash or `.html`. `articleId` is the displayed
  article number, not a size's `sku`. `schemaColour` can list more than the page's colour label.
- Reviews are in the language they were written in.
- Zalando limits how fast it answers, so calls are spaced 6 seconds apart and capped at 120 an hour. Look up the first few
  articles of a search, not the whole page.
## Maintainer notes

Verified signed out on 2026-10-26 UTC using an initially empty isolated home. Genuine browser document captures used `bench/discovery/capture-document.mjs`, which allowed only the exact requested GET document and aborted other requests. This proves server-rendered document content, not a fully hydrated GUI.

Learning pair:

- `adidas-originals-samba-og-unisex-trainers-core-black-ad115o1o3-q11`, capture `cmvpaqy4re1ffaa`, document request 1, displayed article `AD115O1O3-Q11`.
- `adidas-originals-samba-unisex-trainers-whitecardboard-ad115o1pp-a12`, capture `cmvparjlm5a9573`, document request 1, displayed article `AD115O1PP-A12`.

The held-out `adidas-originals-handball-spezial-unisex-trainers-carboncarbongum-ad115p09y-q11` was captured separately as `cmvpasbead23d44`, document request 1. The source and request URLs are `https://www.zalando.co.uk/<productPath>.html`. A Python parser independently read its heading name/brand, article-number detail, canonical link and title colour without using JSON-LD or the operation extraction. Unseen tier-1 replay matched all five fields, including article `AD115P09Y-Q11`.

The response recipe reads the first JSON-LD array item and picks only identity metadata. The article equals that item's `productGroupID`; nested `hasVariant[].sku` refers to size variants and is excluded. `schemaColour` agrees with the document title, while the selected colour text can be shorter. No price association or currency contract is claimed; earlier remote offer amounts conflicted. No control response was observed during this qualification.

Tier-1 verification covered both captured articles and the held-out article. Export kept the public example. A separately empty home reused the export at tier 1 without Cookie or Authorization headers. Direct `vetShared` passed with zero errors and warnings. Exact capture, comparison, verification, fresh-home and vet receipts are under ignored `bench/explore/state/discovery/zalando-qualified-r2/`. The qualification report is `docs/research/discovery/zalando-qualified-r2.md`.

Official UCP participation was screened separately in `docs/research/discovery/zalando-official-screen-r1.md`; it established no anonymous retailer service, UK entitlement or independent-client access contract. No UCP endpoint was guessed or tested.

### 2026-12-24, signed out, tier 1

Added `searchArticles`, `searchFilters`, `countResults`, `getByArticle`, `getSizes` and `getReviews`, and the price, rating and return
days to `getProduct`. The earlier note that remote offer amounts conflicted concerns `price` across sizes: it now comes from the
first `hasVariant` entry, beside that entry's currency.

- Search reads the ordered `edges`, `totalCount` and `facets` in `/catalog/?q=`. The result cards themselves arrive in
  `<div hidden>` blocks that a script moves into place, and their JSON is an object keyed by request, so names and prices
  cannot be read from the search answer.
- `/catalog/?q={articleId}` redirects to that product's page, which `getByArticle` relies on.
- About 60 requests in 20 minutes at one a second brought responses that never came, then HTTP 429: hence the pace.
- Checked: adidas Originals and Puma trainers from 50 to 80 GBP gave 1184 products on the rendered page too, and the
  name and price of PU115P09Z-Q11 (80 GBP) matched its page. Ratings come from the page's JSON-LD; the page itself shows a rating
  for the brand (4.5) beside the product's, so do not mix them up.
