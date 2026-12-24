No account is needed. US consumer store, prices in USD before tax.

- A computer has a `model` (the product) and an `offerId` (one configuration of it). Take both from one `searchProducts` row:
  the price belongs to that configuration.
- `price` and `listPrice` in search are text such as `"$1,199.99"`; `listPrice` and `savings` are null when nothing is off.
  Rows without a `model` are monitors, accessories and parts: `getComputer` does not cover them, use the row's price and `url`.
- `filters` and `category` codes differ per search: read them with the same query first. Two options of one filter widen the
  result. An odd query can return loosely related parts instead of nothing.
- `rating` covers the model, not the configuration, and is absent when nobody has reviewed it yet. `getReviews` then fails
  instead of returning an empty list.
- No delivery address is set, so `availability` says whether the configuration can be ordered, not when it arrives.

## Maintainer notes

Verified 2026-12-24, signed out, tier 1, `api-anything verify dell` passing from an empty home.

All ops read server-rendered documents: `/en-us/shop/search/{query}?t=Shopping&r=&c=&sb=&p=` and
`/en-us/shop/x/spd/{model}/{offerId}` (the category segment is ignored; the JSON-LD Product holds price, rating and the
10 newest reviews). The specs were built by hand from those documents.

- The filter, sort and page params are the ones the page's own controls set: `r` joins refinement codes with commas, `sb` is
  `price,ascending` or `price,descending`. An empty `r`, `c` or `sb` is ignored (388 laptops with and without them).
- Compared with the rendered page: the two-processor search, cheapest first (Dell 16S 2,249.99, XPS 16 2,299.99, then XPS 14).
- Accessory pages (`/apd/`) carry no price in their JSON-LD, so there is no detail op for them.
