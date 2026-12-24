Use a Yahoo ticker from `searchSymbols`: `KO`, `BRK-B` (a dash for the share class), `INFY.NS`, `^GSPC`, `EURUSD=X`, `BTC-USD`. No account is needed. Prices may be delayed.

- To compare companies, call `getKeyStatistics` once for each: numbers are plain, with no thousands or abbreviations. Margins, growth, yields and returns are fractions (0.543 is 54.3%); `changeFraction` too. `debtToEquityPercent` is a percent.
- `currency` is for the price, market cap, targets and dividend; `statementCurrency` for revenue, profit, cash and debt. They differ for some listings (INFY.NS: INR and USD), so never divide one by the other.
- `revenueGrowth` and `earningsGrowth` are the latest quarter against the same quarter a year before; other statement figures are for the last twelve months up to `mostRecentQuarterSeconds`.
- `getFinancials`: the first row gives currency and unit, the second the period end of `p1` to `p5` (`TTM` is the last twelve months). Costs are negative. Yearly only: the site loads quarters after the page. Yahoo writes the last day of the month even when the fiscal year ends a few days before.
- `getAnalystEstimates`: a row with only `table` starts the next table, and the row after it names `c1` to `c4`.
- `getChart`: lists line up by position with `atSeconds`; a null is a bar with no trade.
- Fields ending in `Seconds` are seconds since 1970, UTC. A field Yahoo has no value for is missing, common for banks and funds.
- `getQuote` and `getHistory` return the page's formatted text, without the currency.
- Options need a session Yahoo gives only to browsers; use the site nasdaq.

## Maintainer notes

2026-11-01, logged out in an isolated browser profile. Captured the AAPL and MSFT public quote documents as two learning examples. A held-out NVDA tier-1 call matched the primary quote and summary statistics in its separately captured document. Browser capture aborted non-GET requests. No consent interstitial was encountered.

| Operation | Source |
| --- | --- |
| getQuote | GET `https://finance.yahoo.com/quote/{symbol}/`, using the primary price section and summary statistics in the server-rendered document. |

No crumb, cookie, or session value is required by the saved request. Plain HTTP initially encountered oversized response headers with browser identity headers, and the tier-1 fallback without those headers succeeded.

The initial chart page capture did not expose a completed `/v8/finance/chart/` request. Chart, symbol search, news, and separate key-statistics operations were not qualified in that attempt. No write operation was attempted.

### 2026-11-01 continuation, logged out

Captured the AAPL and MSFT history documents as differing examples. A held-out NVDA call at tier 1 matched the first price row in a separate captured NVDA document. The HTML recipe excludes event rows, which do not have seven price cells. The document request needed the same plain-HTTP fallback without browser identity headers as the quote request.

| Operation | Source |
| --- | --- |
| getHistory | GET `https://finance.yahoo.com/quote/{symbol}/history/`, using the server-rendered daily price table. |

Search-box captures returned autocomplete results for Microsoft, Apple, and Nvidia, but the first direct replay returned HTTP 429. Search was not bundled. A later capture did observe a chart request, but configurable chart history, news, and key statistics were not qualified. Page loads included normal analytics and advertising traffic; non-GET requests during history captures and step-triggered non-GET requests during search captures were aborted.

### 2026-12-24, logged out, tier 1

Added searchSymbols, getKeyStatistics, getFinancials, getAnalystEstimates, getChart, getNews and listStocks. Statistics come from the `quoteSummary` answer embedded in the quote page, statements and estimates from server-rendered tables, the rest from query1.finance.yahoo.com without a crumb.

Compared with values not used for learning: PepsiCo's four years of revenue, cost of revenue and gross profit equal Nasdaq's statements line by line; its price, P/E and trailing revenue agree with TradingView; the Infosys (NSE) price equals NSE's.

What failed: `/v10/finance/quoteSummary` and `/v7/finance/options` answer 401 "Invalid Crumb", and the options page came without contracts. The statement time series now uses opaque field codes, so its tables are read instead. curl with a browser user agent gets 429; the tool's own request does not.
