No account is needed. Each country has its own store, prices and stock: pass the site code the user would shop in (`us`, `uk`, `de`).

- Browse by category (`type`), there is no word search. A row of `listProducts` is one product with its first model; `modelCodes`
  are all its colours and sizes, which `getModels` prices one by one (several at once, joined with commas).
- `price` is what it sells for now, `listPrice` the price before an offer. Both can be missing for a model Samsung does not sell
  itself in that country. `stock` is `inStock` or `outOfStock` in Samsung's own shop, not at other retailers.
- `rating` and `reviewCount` cover the whole product family, and reviews can come from other countries, in their own language.
- `getSpecs` and `getReviews` take `section`, `family` and `slug` from the same row. The US store's links have another shape (no
  `slug`), so for a US product read the specs from another country's store, by a model of the same name, and say so: colours, bands
  and chips can differ. Open `https://www.samsung.com` plus `path` for the US page.
- `getSpecs` starts with an overview, so a few rows repeat further down. Names are in the store's language.
- Filter codes from `listFilters` belong to one category.

## Maintainer notes

Verified 2026-12-24, signed out, tier 1, `api-anything verify samsung` passing from an empty home.

| op | request |
|---|---|
| `listProducts`, `listFilters`, `countProducts` | `GET searchapi.samsung.com/v6/front/b2c/product/finder/newhybris`, sent by the category pages |
| `getModels` | `GET searchapi.samsung.com/v6/front/b2c/product/card/detail/newhybris`, sent by the product pages |
| `getSpecs`, `getReviews` | the server-rendered product page: its specification list and its review JSON-LD |

- `sort` takes `recommended` and `newest`. Any other value (`lowprice`, `highprice`, a made-up word) answers one same fallback order, so
  there is no price sort. `filter1` empty is ignored: 31 UK phones, 12 with `04i01` (Galaxy S).
- The card lookup answered HTTP 403 when sent a parameter the page does not send, so keep its query as it is.
- The category codes in `type` were each called for the UK on this date and returned products.
- Compared with the rendered page: UK MRE65R95HATXXU (2,499.00 GBP, in stock, sizes 65, 75 and 85). Specs and reviews were called for
  a UK phone, a UK TV and a German phone.
