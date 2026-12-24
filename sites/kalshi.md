No account is needed. A series (every Fed meeting) holds events (the January meeting), and an event holds markets, one for each outcome. Go from `searchEvents` to `listOutcomes`, then `getMarket` for the rules.

- Prices are in U.S. dollars on a contract that pays $1, so a `yesBid` of 0.87 and a `yesAsk` of 0.88 mean about 87 to 88%. Use bid and ask: `lastPrice` can be old in a thin market.
- `volume`, `volume24h` and `openInterest` count contracts, not dollars. Times are UTC.
- `result` is empty until the market is settled. `status` `active` means it is trading.
- `searchEvents`: `outcomes`, `yesBids` and `yesAsks` line up by position and cover only the leading markets; `openMarkets` says how many there are. It is the first page of matches.
- `getPriceHistory` takes times in seconds since 1970, and `series` is the part of the market ticker before the first dash. A period with no trade has bid and ask but no prices.

## Maintainer notes

2026-12-24, signed out, tier 1. Reads use Kalshi's public market-data API (api.elections.kalshi.com), which needs no key; `searchEvents` is the website's own search on the same host.

Compared with values not used for learning: the "Hike 25bps" outcome of the January 2027 Fed meeting has the same bid, ask and last price in the search, the event and the market read, and its last daily candle closes there; Polymarket prices the same outcome within two points. kalshi.com itself answers a Vercel "Security Checkpoint" (429) here, so its pages could not be compared.

`markets?event_ticker=` ignores `limit` and answers every market, so listOutcomes has no paging.
