No account is needed.

- **Licences:** `CC-BY` is free and needs a credit: title, seller, the listing's link and "CC BY 4.0".
  `Personal` and `Professional` are Fab's Standard License in two price tiers: Personal for buyers
  with up to $100,000 of commercial revenue in the last 12 months, Professional above it. No credit is required. Old listings may show `UE Marketplace License`. `getListing` prices each.
- `price` in a search is the lowest tier's list price in USD, and 0 can mean only the Personal tier is free
  (`free` is then false). `getListing` prices are in the currency of the caller's country: read `currency`.
- `rating` 0 with `ratings` 0 means nobody has rated it.
- For the next page pass `nextPage` as `cursor`. Fab gives no total. Rare words still return loose matches,
  never an empty list, so check the titles.
- `seller` must be the exact name.

## Maintainer notes

2026-12-24, signed out, tier 1. The ops call the JSON routes fab.com's own pages use (`/i/listings/search`,
`/i/listings/<id>`, `/i/store/listings/<id>/reviews`).

Held out: Desert Castle. Title, seller, CC-BY, price and 15 ratings match its page; the first results for `castle` are those
of fab.com/search. Every filter changed the answer. Left out: `sort_by=-averageRating` (falls back to
newest), `licenses=cc0` (refused) and the total review count, which the picked list cannot carry.
Licence terms are from fab.com/eula and Epic's "Licenses and Pricing in Fab" page.
