No account is needed. This is ebay.com only. There is **no search and no single-listing read**: eBay refuses both signed out.

- Is the seller any good? `getSeller`, then `listSellerFeedback` with `rating=NEGATIVE`. `topRated` is there only for a Top-rated
  seller. `ratingValues` are out of 5, in the order of `ratingNames`. Take the username from the listing or from the user.
- What did buyers pay? `searchSellerFeedback` with item words gives real prices paid to that seller, with the currency in
  `price` (`US $5.67`, `GBP 349.79`). It covers that seller only and may name a listing with several variants. It is not eBay's
  sold-items search.
- `when` is coarse (`Past month`, `Past 6 months`). Feedback can be eBay's own automatic one ("Order delivered on time with no issues").
- `itemId` opens as `https://www.ebay.com/itm/<itemId>`.
- `browseCategory` is one page of what eBay features, not the cheapest. A listing with variants can show price 0. `listCategories`
  is long: ask for more characters or save it.
- Calls are spaced 4 seconds apart. eBay sometimes answers with a "Please verify yourself" page, which can be reported as `input` with
  "embedded data not found". For a seller you know exists, wait a minute and call once more.

## Maintainer notes

Built and checked on 2026-12-24, signed out. All ops answer at tier 1. `browseCategory` is often refused (403) with the browser's headers and
answered without them, which the engine tries by itself; once it took tier 2.

- Refused here in the browser and over plain HTTP: `/sch/i.html` (search, sold and completed items), `/itm/<id>`, `/str/`, `/usr/`, and
  `/b/...` with a filter or `_pgn=2` (403 "Error Page"). So there is no search, listing, filter or paging op.
- The feedback ops read the page's embedded model (`"modules":{`, `"feedbackView":{`). The `filter` value is one string holding period and
  rating. The site ignores period and rating when `q` is set, so `searchSellerFeedback` does not offer them. Buyer names are masked by eBay
  and left out here.
- `browseCategory` reads the page's schema.org JSON. The visible cards sit inside a `display:none` block until script runs, so an HTML recipe finds none.
- Compared with the page: on saved pages of `thrift.books` and `musicmagpie` the score and percent equal the visible ones, and all 25 comments
  equal the visible table. Held out: `musicmagpie`, with each param sent alone. One response carried an older score (4,815,932 against
  5,037,707 seconds later): that was eBay's page, visible text included.
- ebay.co.uk and ebay.de are other hosts, and an op has one fixed host, so they are not covered.
