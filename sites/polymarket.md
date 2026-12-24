No account is needed. An event ("Fed Decision in March?") holds one or more markets, each a yes-or-no question on one outcome. Go from `searchEvents` to `listOutcomes`, then `getMarket` for the rules or `getPriceHistory` for the chart.

- A price is a probability: `yesPrice` 0.35 is 35%, and pays $1 if it happens. `prices` lists the outcomes in the order of `outcomes`. When `outcomes` is not Yes and No (a match), `yesPrice` belongs to the first one named.
- `bestBid`, `bestAsk`, `spread`, `change1d` and `change1w` are for the first outcome; the changes are in price, so 0.02 is two points. A missing change means none was recorded.
- Volume, liquidity and open interest are in U.S. dollars. Times are UTC; `asOf` is when the site last updated the record, and `atSeconds` is seconds since 1970.
- `getPriceHistory`: a wide `stepSeconds` for a long `interval`. Fine steps expire, so an old range asked for in 60 or 300 seconds comes back empty.
- An event past its `endDate` can still be open while it waits to be settled. Read the rules before saying what a market predicts.
- Traders, their positions and comments are left out.

## Maintainer notes

2026-12-24, signed out, tier 1. Reads use Polymarket's public, keyless APIs: gamma-api.polymarket.com for events and markets, data-api.polymarket.com for price history.

Compared with values not used for learning: the event pages for "How many Fed rate cuts in 2026?" and "US recession by end of 2026?" show the same outcomes and prices.

What failed: the older clob.polymarket.com price history answers that it was retired. `public-search` ranks better than `title_search` but leaves out its list when nothing matches, so an empty search would look broken.
