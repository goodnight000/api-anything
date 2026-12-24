No account is needed. US store, prices in USD before tax.

- `itemNumber` is Newegg's own number (`14-137-931`); `9SI...` numbers are marketplace sellers' listings. The code in a
  product link (`N82E16814137931`) works too.
- `seller` null means Newegg itself sells it. When `inStock` is false, `price` is what it last sold for
  (the page's "Sold Price"), not an offer.
- In `listOffers`, the price to pay is `unitPrice` minus `instantSavings`. The first row is the item itself.
- `reviewCount` counts ratings of the whole product family, as the product page does. `getReviews` returns only written
  reviews, so it lists fewer. Pass the `itemGroupId` from `getProduct` for the family's reviews, or `0` for this item only
  (use 0 when the product's own group is 0).
- `filterIds` are per search: read them from `searchFilters` with the same query. Two brands widen the result; a brand and
  "Sold by Newegg" narrow it. An odd query can return loosely related products instead of nothing.
- Every call runs in a page of the local Chrome (5 to 7 s).

## Maintainer notes

Verified 2026-12-24, signed out, `api-anything verify newegg` passing from an empty home.

| op | request |
|---|---|
| `searchProducts`, `searchFilters`, `countResults` | `GET /p/pl?d=&N=&LeftPriceRange=&Order=&page=`, `window.__initialState__` |
| `getProduct` | `GET /p/{itemNumber}` (redirects to the full link), `window.__initialState__.ItemDetail` |
| `listOffers` | `GET /product/api/MoreBuyingOptions` |
| `getReviews` | `GET /product/api/ProductReview?reviewRequestStr={json}`, sent by the page's Reviews tab |

- Tier 2: Node's fetch got a Cloudflare challenge (403, `cf-mitigated`) on every address, while the same requests from a
  page in plain Chrome answered.
- Reviews are keyed by `ItemGroupId`; `ItemNumber` decides only when the group is 0. `NeweggItemNumber` must not be blank
  (HTTP 400) and takes either number form. `SortOrderType` values are the page's own menu: 1 Most Helpful, 0 Date Posted,
  2 Highest Rated, 3 Lowest Rated, 5 Ownership.
- `N` takes several ids separated by spaces: MSI + ASUS gave 28 results in 600-1000 USD, MSI + sold by Newegg gave 18.
- Compared with the rendered pages: 14-932-768 (price 1449.99, was 1690.99, 275 ratings, lowest other seller), and the
  filtered search MSI, 600-1000 USD, cheapest first (same first four products, prices and stock).
- The specs were built by hand from captured requests (page 125 requests; the reviews and offers requests came from the
  Reviews tab of 14-137-931), then checked with items not used while building.
