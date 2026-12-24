Use a U.S. ticker in capitals, from `searchSymbols`. No account is needed. Amounts are U.S. dollars.

- `getFinancials`: statement amounts are in thousands of dollars. `periods` names the columns: `value2` is the latest period, `value5` the oldest, and `value1` in each row is the line. Ratios are percents. `--` and an empty string mean no value.
- `getQuote`: `lastSale` with `asOf` is the latest trade, which can be before or after hours; `closePrice` with `closeAsOf` is the last regular close, given only outside regular hours.
- `getEarningsHistory`, `getEarningsForecast` and `getEarningsCalendar` give EPS in dollars; `($0.41)` is a loss. `time` in the calendar is `time-pre-market`, `time-after-hours` or `time-not-supplied`. A day with no reports is empty.
- `screenStocks`: `total` counts the matches and `asOf` says which close the prices are from. For conditions on growth, margins or valuation, use the site stockanalysis or tradingview.
- `getOptionChain`: fields starting `c_` are the call, `p_` the put; a row with only `expirygroup` starts the next expiry.
- `getPriceTarget` can include old targets, so compare its range with another source.
- An unknown ticker answers an error that names `status.rCode`. Dates in args are YYYY-MM-DD.
- `getStockInfo` gives only the listing: `exchange` is Nasdaq's label, such as NASDAQ-GS.

## Maintainer notes

2026-10-26 UTC, fresh signed-out browser profile, no private-cookie import or login. Real source-CLI captures: cmvpbhbik for the Apple summary, selected request 172; cmvpbko7q for the Microsoft summary, corresponding info request 166. Frontend GET https://api.nasdaq.com/api/quote/{symbol}/info?assetclass=stocks supplies data scoped to data.symbol. This was observed traffic, not an inferred endpoint. The trigger is the stock summary page. Lowercase source summary URLs were captured; the uppercase-symbol trigger spelling and automatic healing were not exercised.

The actual Symbol Screener link from the public summary/hub grounded its frontend capture cmvpbjdfj. Request 138 supplied the Microsoft and held-out NVIDIA summary URLs. Independent NVDA identity comparison uses that screener's separate row plus TradingView's public NVIDIA instrument document, not a second read of the info response. The attempted separate Nasdaq NVIDIA source-document GET was resource-denied before launch. The root docs previously established Nasdaq Basic as a licensed/contact-trial product; no licensed feed, credential or trial was requested.

The first held-out replay used an initially empty home and sent no cookies. Nasdaq then issued anonymous visitor cookies that normal verifySite calls reused. No captured/imported browser cookies were installed in that home. An earlier strict harness rejected these subsequent cookies locally before network; that run was preserved and corrected. Exact exported bytes, final verifySite with maxTier 1, control audits and vetShared results are recorded in docs/research/discovery/finance-qualification-r4.md and its ignored evidence directory. The document alone had unavailable quote placeholders. Full source-CLI capture observed actual frontend traffic, but no claim is made that every visual GUI element was checked.

### 2026-12-24, signed out, tier 1

Added every op but getStockInfo, from the frontend's own requests to api.nasdaq.com. Compared with values not used for learning: PepsiCo's four years of revenue, cost of revenue and gross profit equal Yahoo Finance's; its regular close, day range and year range equal Yahoo's and TradingView's; Paychex's reported quarter is in the calendar of its date. Each screener filter narrowed the count: energy 197, large 42, Canada 7, NYSE 6, buy 3.

A request without the site's own headers hangs until it times out. `calendar/splits` ignores its date, so it was left out, and insider trades and holders name people, so they were too.
