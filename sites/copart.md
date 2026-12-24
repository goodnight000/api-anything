No account is needed. Bidding needs a membership, which these reads do not touch. Copart covers the
US and Canada here.

- `make` and `model` are capitals and must match Copart's spelling exactly: `F150`, not `F-150`.
  `listModels` gives the spellings in use, which include yard typos and trims (`COROLLA`, `COROLLA LE`), so
  the plain name finds most but not all.
- `searchLots` lists lots with a sale date first, soonest first; lots without one follow, and have
  no `auctionTime`. `page` starts at 0. `countLots` gives the total for the same filters.
- `estimatedRetailValue` is Copart's or the seller's estimate for the car undamaged; -1 means none was
  given. `buyNowPrice` 0 means there is none, and `currentBid` 0 that nobody has bid yet. All are
  in `currency`, before Copart's fees, which are large.
- `odometer` 0 usually means no reading: set `minOdometer` to 1 to leave those out. `odometerStatus` says
  whether it is `ACTUAL`. Canadian lots can be in kilometres.
- `auctionTime` and `lastUpdated` are milliseconds since 1970. `saleStatus` `Pure Sale` has no reserve;
  `Minimum Bid` has one; `On Approval` waits for the seller.
- Final sale prices are not public. To follow a price, call `getLot` until the auction and keep the last
  `currentBid`. A lot number that does not exist answers an error that names `data.lotDetails`.
- A lot's page is `https://www.copart.com/lot/{lot}`.

## Maintainer notes

Verified 2026-12-24, logged out, over plain HTTP (tier 1), from a fresh home, with no cookies.

| Operations | Request |
| --- | --- |
| `searchLots`, `countLots`, `listModels` | `POST www.copart.com/public/lots/search-results`, a JSON search that changes nothing |
| `getLot` | `GET www.copart.com/public/data/lotdetails/solr/{lot}` |

- The site's HTML pages answer plain HTTP with an Imperva script page; the JSON ones do not. In
  ordinary Chrome both load. If the JSON starts to refuse plain HTTP, the browser tier is the fallback.
- Each filter is its own entry under `filter`; entries are ANDed. One that is not set holds
  `*:*`, which matches every lot. A `field:*` default would drop lots with no value: with it, Corollas
  went from 9,819 to 2,918.
- Each filter was sent alone for the Toyota Corolla (9,819 lots) and its rows checked: 2018 or later 4,587,
  2018 to 2020 1,668, 1 to 50,000 on the odometer 1,532, clean title 502, runs and drives 6,091,
  California 945, hail 92, Buy It Now 286, on sale within 7 days 1,523. Every damage and condition code has lots.
- `start` alone does not page; `page` does. Sorting by `high_bid` answers nothing.
- The page's own request for "toyota corolla" as free text counted 11,156 lots and the same body sent
  plainly 54,182, so free text is left out and make and model are filters.
- Lot 76668856 was compared with its rendered page: title, odometer, title type, engine,
  bid, sale time and yard agreed.
- The masked VIN is as the site shows it signed out. The licence plate in the data is not picked.
