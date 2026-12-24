No account is needed. India store, prices in INR. No delivery address is set, so `stock` and `availability` are for the
country, not for a pincode.

- `pid` is the 16-character product id, also the `pid=` value of a product link. Each colour and size has its own.
- Filters: call `searchFilters` with the same query and pass an option's code as `filter` (and another as `filter2`), exactly as
  returned: `facets.brand%5B%5D=HP`. An odd query can return loosely related products instead of nothing.
- `ratingCount` counts star ratings, `reviewCount` the written reviews. `oneToFiveStars` lists how many gave 1, 2, 3, 4 and 5.
- Ratings and reviews are shared by all variants of a product; `variant` names the one a review is about.
- Fashion results carry no rating, stock or specs in the search answer: open the product for those.
- `path` goes after `https://www.flipkart.com`.

## Maintainer notes

Verified 2026-12-24, signed out, tier 1, `api-anything verify flipkart` passing from an empty home.

All ops read server-rendered documents: `window.__INITIAL_STATE__` of `/search`, of `/x/p/itm?pid=` and of
`/x/product-reviews/itm?pid=`, and the product page's JSON-LD for `getProduct`. The slug and the `itm...` part of a product link
are ignored by the site: only `pid` decides. The specs were built by hand from those documents.

- Filters are repeated `p[]` pairs; an empty one is ignored. HP laptops from 30000 to 50000 INR gave 65 of 1429 laptops.
- `getSpecs` and the review ops find their widget whichever slot of the page it is in.
- Compared with the rendered pages: COMGGVF8XSZGNQPV (48,766, was 53,333, 3.6 stars, 96 ratings, specification rows) the
  first results of the HP laptop search, and the review page's own text for MOBHQV9YCUG4ZQZK (53,875 ratings, 3,682 reviews and the five star counts).
