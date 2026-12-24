No account is needed. The screener and comparison take tickers with a colon (`NASDAQ:PEP`), `getInstrument` with a dash (`NASDAQ-PEP`).

- `price` is in `currency`; `marketCap`, `revenueTtm` and `epsTtm` are in `statementCurrency`. With market `global`, and in `compareStocks`, those are converted to U.S. dollars; in a country's market they are in that country's currency. Never divide one kind by the other: use `pe` and the other ratios.
- `...Percent` fields are percents. Trailing figures cover the twelve months up to `lastFiscalPeriodEndSeconds` (seconds since 1970). `dataDelay` `delayed_streaming_900` means the price is 15 minutes late. No time of the price is given. `analystRating` runs from 1 (strong buy) to 5.
- `compareStocks` leaves out a ticker it does not know, for example with the wrong exchange (`NYSE:PEP`): count the rows.
- `screenStocks`: call `countStocks` with the same filter for the total. A country's market lists one share once per exchange and includes preferred shares; add {"left":"is_primary","operation":"equal","right":true} for one row per company.
- Fields for `filter` and `sortBy`: market_cap_basic, close, change, volume, price_earnings_ttm, price_sales_current, enterprise_value_ebitda_ttm, total_revenue_yoy_growth_ttm, earnings_per_share_diluted_yoy_growth_ttm, gross_margin_ttm, operating_margin_ttm, net_margin_ttm, return_on_equity_fq, debt_to_equity_fq, dividends_yield_current, sector, RSI, Perf.Y, Perf.YTD.
- `listSectorInstruments` gives the first rows of a U.S. sector page, up to 100.

## Maintainer notes

2026-10-26 UTC, signed out in a fresh isolated profile, without browser-cookie import. Actual exact-GET frontend document captures: cmvpbihy1269444 for NASDAQ-AAPL and cmvpbjtvu19de74 for NASDAQ-MSFT, request 1 in both. Other requests were aborted by the experimental capture-document helper; inline scripts may execute. These are document captures, not full GUI verification.

The source is https://www.tradingview.com/symbols/{instrument}/ and the instrument-scoped window.initData.symbolInfo JSON assignment. Source navigation grounded NASDAQ-MSFT and held-out NASDAQ-NVDA. Independent third-input comparison uses NVIDIA's visible h1, quote-header symbol and separate FinancialProduct JSON-LD ticker, ISIN and currency, rather than reading symbolInfo again. Official widget data FAQ says TradingView has no data API; no brokerage integration was used.

Exact exported bytes, initially empty-home tier-1 reuse and verifySite with maxTier 1, control audits and vetShared results are recorded in docs/research/discovery/finance-qualification-r4.md and its ignored evidence directory. Only AAPL, MSFT and NVDA were checked. No price, session-status or live-market guarantee is made.

2026-10-28 UTC depth qualification, signed out. listSectorInstruments uses actual exact-GET frontend captures of the U.S. electronic-technology and technology-services sector pages, selected document request 1. A separate health-technology sector is held out from learning. The recipe reads the selectable-rows table and its two symbol links, omitting prices, ratings and other financial columns. Sector slugs are grounded in actual navigation. First-call empty-home proof, independent Python HTMLParser row-by-row comparison, unchanged NASDAQ detail handoff, all-case tier-1 verification, exact export hashes and retained artifact manifest are in docs/research/discovery/tradingview-depth-qualified-r1.md. These are SSR document reads; other requests were aborted, and the hydrated GUI and market availability remain untested. This is not an official TradingView feed.

### 2026-12-24, signed out, tier 1

Added screenStocks, countStocks, compareStocks and getNews. The first three POST a query to scanner.tradingview.com, the screener's own backend; it only reads. Compared with values not used for learning: PepsiCo's price, P/E and trailing revenue agree with Yahoo Finance; TCS's price equals NSE's.

An unknown column answers null and no error. `symbol-search.tradingview.com` answers 403, so there is no symbol search here.
