No account is needed. US store, prices in USD before tax.

- `searchProducts` lists the results in the page's order. The site sends price, rating and stock for only the first few cards; the
  others have just `skuId` and `kind`. Pass their SKUs, joined with commas, to `compareProducts` for names, ratings and review counts.
- For the price of one product, call `searchProducts` with its full `title` as `query` and take the row with its `skuId`, among the
  first rows. Do not search for the SKU itself: the site sends that to a page that does not load.
- A row with `sponsored` is a paid placement: it can ignore the sort order, and the product can appear a second time.
- `filters` is `code=option` from `searchFilters`, joined with `^`: `brand_facet=MSI^condition_facet=New`. Options keep their
  spelling and spaces.
- `buy` is `ADD_TO_CART` or `SOLD_OUT` for the site's default location. Store pickup, delivery dates and specifications are not
  covered.
- `compareProducts` leaves out a SKU it does not know instead of failing, so compare the count with what you asked for.
- `rating` 0 with `reviewCount` 0 means not reviewed yet.

## Maintainer notes

Verified 2026-12-24, signed out, tier 1, `api-anything verify bestbuy` passing from an empty home.

| op | request |
|---|---|
| `searchProducts`, `searchFilters`, `countResults` | `GET /site/searchpage.jsp?st=&intl=nosplash&qp=&sp=&cp=`, the `search` answer embedded in the page |
| `compareProducts` | `GET /suggest/v1/fragment/products/www?skuids=`, the search box's own lookup |
| `getRatings`, `getReviews` | `GET /ugc/v2/reviews` |

- `intl=nosplash` skips the choose-your-country page that visitors outside the US get.
- The result cards arrive in `<div hidden>` blocks that a script moves into place, so search is read from the embedded JSON, whose
  `sponsoredDocuments` holds the whole grid in order, paid cards included.
- Price by name: for 6614740, 6376553, 6644034 and 6678571, the title from `compareProducts` found the product in row 1 or 2 with its
  price.
- Not added: product pages (`/product/...`) closed the connection for a plain request and for Chrome alike. The price and delivery
  reads on `POST /gateway/graphql` close plain connections too; from Chrome they answered only in a profile that had visited before
  and failed every time from an empty one.
- Compared with the rendered search page: "rtx 5070", MSI only, cheapest first: the same first four products and prices (279.99,
  899.99, 919.99, 939.99).
