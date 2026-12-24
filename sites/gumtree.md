No account is needed. Prices are asking prices in pounds, without delivery or buyer protection.

- `search` gives `category`, `slug` and `adId`: pass all three to `getListingMetadata` (price, condition, date, description) and
  `getListingSeller`.
- Is the seller any good? `getListingSeller` gives the rating out of 5 with its count and how long they have been posting. Many private
  sellers have no rating: the field is then missing.
- `distance` works only with a place in `location`. `search` looks at things for sale. `searchCategory=all` adds jobs, flats and
  services, but there Gumtree ignores price limits and `condition`: never call such rows "within budget".
- Rows the site adds from outside your search are left out. `attributes` can hold the condition, the seller type or car details.
- Calls are spaced several seconds apart. After three or four searches in a short time the site can show a bot check, reported as `drift` with "matched
  nothing": wait a few minutes; the op is not broken.
- Listings come down within weeks. A removed one is `input`.

## Maintainer notes

On 2026-12-24, signed out: added `search` and `getListingSeller`, and `getListingMetadata` now returns condition, location, date and
description from the same product metadata. All answer at tier 1.

- `search` reads the visible cards. The page's full data is `window.clientData`, percent-encoded JSON in a string, which no recipe can read; it
  holds the total and the posting date of each row, so neither is returned. The heading shows the total ("249 ads for brompton").
- An empty `search_category` or `page` is a 404, so `for-sale`, `uk` and 1 are defaults. Empty price, distance and condition are neutral.
- Price limits, tried with £50 to £150 on `guitar`: 33 of 33 rows inside with `for-sale`, 33 of 33 with `music-instruments`, and 26 of 31
  outside with `all` (`thinkpad` £100 to £200 with `all`: 19 of 28 outside). So `all` is not the default.
- The bot check is HTTP 247 with a 561-byte script page (`rbzns`). It came after 3 to 15 searches and
  cleared by itself in 5 to 15 minutes; listing pages kept answering meanwhile. So `verify` has one search check only: the empty search was
  confirmed by hand and has no check. Nothing was done to get past it.
- A `seller_type` filter exists on the site, but `private` returned the same rows on every page tried and `trade` could not be confirmed, so it is
  not offered.
- Compared with the page: on `brompton` in for-sale, Manchester + 10 miles, cheapest first, the heading said 13 ads and the recipe found 13 rows,
  without the 6 rows from outside the search. An empty search gives `[]` though the page shows 10 unrelated ads.
- Each of price floor, price cap, condition, dearest first and newest was sent alone on `thinkpad` and changed the answer as it should.
- Seller names are on the page and are left out.

Qualification receipts, exact public inputs, signed-out checks and limitations are in [gumtree-qualified-r4.md](../docs/research/discovery/gumtree-qualified-r4.md). Learning reused two genuine exact SSR document captures with all other requests aborted. No fully hydrated GUI claim.

The folding-bike check (`1803924977`) answered HTTP 410 by 2026-11-26 and was replaced with a current folding-bike listing from the site's search, `brompton-bike-/1805382186`, which answered at tier 1. That listing answered HTTP 410 by 2026-12-04 and was replaced the same way with `dahon-vitesse-folding-bike-blue-light-weight-good-condition-/1805670230`, which returned its title and GBP 190.00 asking price at tier 1. Listings expire within weeks, so expect to replace these again. The request and recipe are unchanged.
