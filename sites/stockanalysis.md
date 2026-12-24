No account is needed. For the U.S. ops pass the plain ticker (`KO`, `BRK.B`). `searchSymbols` writes a foreign listing as `exchange/ticker` (`nse/INFY`): split it for `getForeignQuote` and `getForeignFinancials`, or write it `NSE-INFY` for `getForeignPriceHistory`. `type` is `s` U.S. stock, `e` ETF, `sy` other listing.

- **Statements** (`getFinancials`, `getForeignFinancials`): the first row states currency, unit (millions) and fiscal year. `Fiscal Year` or `Fiscal Quarter` and `Period Ending` rows give the period of each position in `values`; they repeat before each section. Per-share rows are not in millions. `-` means not reported. The statement currency can differ from the trading currency (Infosys reports in USD, trades in INR). Free pages show about 5 years or 20 quarters.
- **Quotes**: `listing` ends with the currency, `asOf` is the time of the price. The second number beside market cap, revenue, income and EPS is the change over a year. London prices are in pence (GBX) while the market cap is in pounds.
- `getEstimates`: columns ending in `E` are forecasts; `Upgrade` marks a value the site sells.
- **Screener**: amounts are in USD, growth, margins and yields in percent. `price` is from `priceDate`; statement figures are for the twelve months up to `lastReportDate`. An unknown field or value in `filters` gives total 0, and an unknown column is left out. In an industry name write ` = ` for ` - ` (`industry-is-Software = Application`).
- More screener fields: peRatio, psRatio, pbRatio, pegRatio, evSales, evEbit, evFcf, fcfYield, dividendYield, payoutRatio, buybackYield, revenueGrowthQ, revenueGrowth3Y, revenueGrowth5Y, epsGrowth, netIncome, ebitda, fcf, fcfMargin, ebitdaMargin, roe, roic, debtEquity, currentRatio, netCash, beta, rsi, ch1m, ch1y, high52ch, low52ch, averageVolume, shortFloat, analystRatings, priceTargetChange, nextEarningsDate, exchange, country, employees, ipoDate.

## Maintainer notes

2026-12-24, signed out, plain HTTP, tier 1. Pages are server-rendered; `/api/search`, `/api/symbol/.../history` and `/_api/endpoints/screener/table` are the site's own frontend endpoints, read from its scripts (the table query is the one its industry and list pages send).

Compared with values not used for learning:

- PepsiCo's quarterly balance sheet: all 63 rows and 20 columns equal a separate parse of the page.
- JPMorgan: all 109 statistics, the quote's figures and the latest dividends equal a separate parse of the pages; so do Microsoft's latest ratings and Shell's London quote.
- Semiconductors: 67 matches, the count on the industry page. Software (Application): 225 against 224 there, because the page drops second share classes.

What failed or was left out:

- A headless Chrome gets a Cloudflare challenge here, so a browser heal will not work; plain HTTP with the tool's own headers was answered every time. A bare `Mozilla/5.0` user agent was challenged.
- The history endpoint ignores ranges and intervals it does not know and answers 1Y daily (`1M`, `3Y`, `MAX`, `Yearly`), so the enums list only the ones that changed the answer.
- An unknown ticker in the history endpoint answers HTTP 400 "Unknown error".
- `__data.json` holds the statements as unrounded numbers but in SvelteKit's flattened form (devalue), which no recipe can read; the tables are used instead.
- No filter takes a list of tickers, so comparing named companies is one `getFinancials` or `getStatistics` call each.
