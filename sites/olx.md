No account is needed. This is OLX Poland (olx.pl); prices are in PLN and text is in Polish.

- Query in Polish for the best results (`rower górski`, not `mountain bike`). OLX never says "nothing found": a query with
  no match returns loosely related ads, so check the titles.
- The first one or two rows are often paid placements (`promoted: true`). They ignore `sort` but obey the filters.
- `place` is `oferty` for the whole country, a city slug (use `citySlug` from a result; some carry a number,
  `biale-blota_41973`) or a top category. For a subcategory use `searchCategory`, which searches the whole country.
- A search stops at page 25, about 1,000 ads. Narrow by price or city to see the rest.
- `price` is missing on a free, exchange or job ad: read `priceText`. `condition` is the site's Polish label (Nowe new, Używane
  used, Uszkodzone damaged, Odnowione refurbished).
- `adId` is missing for an ad hosted on a sister site (Otomoto, Otodom): open its `url`.
- Is the seller any good? `getSellerRating` with the ad's `sellerId`, then `isBusiness` and `sellerSince`. Most private
  sellers have no rating yet, which is not a bad sign.

## Maintainer notes

Built and checked on 2026-12-24, signed out. Everything answers at tier 1.

- `search`, `searchCategory` and `getListing` read `window.__PRERENDERED_STATE__`, a JSON string in the server-rendered page.
  The JSON API behind it (`/api/v1/offers`) answers 403 from CloudFront outside a page, so it is not used.
- An optional param that is left out sends the template's literal, so the stored literals are ones OLX reads as "no filter":
  empty strings and `relevance:desc`. With them `iphone 13` reports the same 17,087 ads as the bare URL. An empty
  `search[order]` is a 404.
- `getListing` opens `/d/oferta/x-ID<adId>.html`, which redirects to the ad's full address.
- `getSellerRating` is the request the ad page makes. The page also asks for the seller's phone, email and address; those
  requests are left out on purpose, and no op returns a private seller's name.
- Compared with the page: `thinkpad x1 carbon` in Wrocław up to 900 PLN, cheapest first: 40 cards on the page Chrome received
  and 40 rows, the same titles, prices and conditions. On the same query each optional param was sent alone and changed the
  answer as it should (a price floor, a price cap, damaged only, two orders, page 2, one city).
- The ad total (`visibleElements`) is in the page, but a list op cannot return it beside its rows.
- Example ads expire within a month. Replace `adId` in `getListing` with one from `search`.
