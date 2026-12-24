No account is needed. India store, prices in INR.

- `query` is free text. `filters` takes `filter:option` pairs from `searchFilters`: `Brand:Puma,Nike::Color:Black`. Options of
  one filter widen the result, different filters narrow it. An odd query can return loosely related products instead of nothing.
- `searchProducts` returns the first 50 products (`countResults` says how many match). To see more, split the search: a price
  range at a time, one brand at a time, or the other sort orders.
- `price` is what the product sells for, `mrp` the list price. In `getProduct`, `sizeInStock` lines up with `sizes`.
- `path` is the product page's address after `https://www.myntra.com/`; it can be the bare product id.
- `ratingCount` counts ratings, `reviewCount` the written reviews that `getReviews` pages through. `updatedAt` is a time in
  milliseconds since 1970. Page 1 puts the most helpful reviews first, and one of them can appear again on a later page.
- `countResults` returns price, discount and rating bands in one list: `149.0 TO 32600.0` is rupees, `10.0 TO 100.0` is percent
  off, `1.0 TO 5.0` is stars.

## Maintainer notes

Verified 2026-12-24, signed out, tier 1, `api-anything verify myntra` passing from an empty home.

Every op reads `window.__myx` from the server-rendered page: `/{query}?f=&rf=&sort=`, `/{productId}` and
`/reviews/{productId}?page=`. The specs were built by hand from those documents.

- The price filter is always sent (`rf=Price:0.0_1000000.0_0.0 TO 1000000.0` by default): "running shoes" gave 18281 with
  it and 18292 without, the same first six products.
- Checked filters: black Puma running shoes from 1000 to 3000 INR gave 126 products, all Puma, black and in range.
- No paging: the document ignores `p`. The page's Next button calls `GET /gateway/v4/search/{query}?rows=50&o=49&p=2`, which
  reads its position from a `pagination-context` header holding a cache key the server made for that visit. Without that key it
  answers page 1 again.
- Compared with the rendered pages: the black Puma search (126 items, first two products and prices), and product 32093862 (price, MRP, rating, rating count, seller).
