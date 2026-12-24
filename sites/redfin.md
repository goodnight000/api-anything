No account is needed. US homes only; prices are in USD.

- Regions go by Redfin's own number, the one in the region's address: `30818` in
  `redfin.com/city/30818/TX/Austin` (`regionType` 6), `172898` in
  `redfin.com/neighborhood/172898/TX/Austin/Hyde-Park` (1), `2866` in
  `redfin.com/county/2866/TX/Travis-County` (5). No op turns a place name into the number: take it from
  a Redfin link, or go from a region you know with `nearbyRegions` (`kind` city is type 6,
  neighborhood is type 1). ZIP codes are not covered, since their address does not hold the number.
- A region number that does not exist is not refused: a search answers homes from elsewhere, so check
  `city`, and `marketTrends` answers an empty object.
- `searchHomes` and `soldHomes` page by `start`: add `limit`. `countHomes` gives the total for sale. No
  op counts sales.
- `countHomes` can answer `input: no results` where homes exist: for some filters Redfin sends no totals
  (Seattle, $700,000 to $800,000). Never report that as zero: check with `searchHomes`.
- To compare a home with recent sales, use `comparableSales`, or `soldHomes` with limits around
  its beds, `sqft` and `yearBuilt`. `soldDate` and `dateMs` are milliseconds since 1970.
- Sale prices are not public in some states, Texas among them. There `salePriceHidden`
  is true, `price` is the last list price, and `priceHistory` shows the sale with no price.
- `priceHistory` leaves out `date` on listing events, whose `dateMs` is still there, and a sale can
  appear once per source.
- Filters read the listing, and a home's fields can come from the public record, so a few rows of
  `soldHomes` fall outside the size, bed or price limits. `maxDaysOnMarket` lets a home through a
  day late and keeps "Coming Soon" homes, which have no `daysOnMarket`.
- `homeType`: 1 house, 2 condo, 3 townhouse, 4 multi-family, 5 land, 6 other, 7 manufactured, 8 co-op.
  `status` is the listing service's own word. Prefix `path` with `https://www.redfin.com`.

## Maintainer notes

Verified 2026-12-24, logged out, over plain HTTP (tier 1), from a fresh home. All requests are GETs to
`www.redfin.com/stingray/api/...`, the JSON the site's own pages are built from; answers start with
`{}&&`.

| Operations | Path |
| --- | --- |
| `searchHomes`, `soldHomes` | `gis` |
| `countHomes` | `gis-aggregates` |
| `homeFacts`, `priceHistory` | `v1/home/details/belowTheFold` |
| `comparableSales` | `home/details/similars/solds` |
| `marketTrends`, `nearbyRegions` | `region/{type}/{id}/99/trends`, `.../more-resources` |

- Compared with the Austin page for 300,000 to 500,000 dollars and 3 or more beds: the page said 1,327
  homes, `countHomes` 1,323 a few minutes later, the number the page's own data carried. All 41 homes drawn on
  that page agreed with `searchHomes` on price, address, size and beds.
- Each filter was sent alone on 100 homes and its range checked: listing size 2,000 to 2,200, year 2000 to
  2010, price 400,000 to 450,000 and 3 or more baths all held for homes for sale. `min_sqft` and
  `max_sqft` alone are ignored; `min_listing_approx_size` and `max_listing_approx_size` work. Without
  `mpt=99` every filter is ignored. The page moves with `start`; `page_number` alone does nothing.
- `sf` must be left out for sales, or active listings come back instead.
- The site's default order, `redfin-recommended-asc`, answers each page unsorted, so pages overlap when
  `start` is not a multiple of the page size. It is left out.
- Not covered because the site refuses them from here: the place-name lookup
  (`stingray/do/location-autocomplete`, 403 in Chrome too), `aboveTheFold`, `avm` and
  `mainHouseInfoPanelInfo` (403). HTML pages answered 200 at first, then 202 with an empty body, a
  bot challenge, after about ten requests. The JSON paths above kept answering.
