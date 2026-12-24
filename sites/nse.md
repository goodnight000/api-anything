No account is needed. NSE moved its site to nseindia.in; nseindia.com still redirects there. Prices, turnover and market cap are in Indian rupees (INR), not crores or lakhs. Times are India Standard Time.

- Get the symbol and its `series` from `searchSymbols`. Most shares trade in `EQ`; a share in another series (`BE`, `SM`, `ST`) answers only under that one.
- Dates in args are `DD-MM-YYYY`; option expiries are `DD-Mon-YYYY`. Give `from` and `to` together.
- `getPriceHistory` answers the newest 70 trading days of the range. For more, call it again with `to` set before the last row, and keep a range under three years.
- `getIndexStocks`: the first row is the index. Its names come from `listIndices` (`NIFTY 50`, `NIFTY BANK`, `NIFTY IT`, `NIFTY 500`). In `listIndices`, `pe`, `pb` and `dividendYield` are for the index, `dividendYield` in percent.
- `getOptionChain`: a side with no contract at that strike is all zeros. Open interest is in contracts. Read `getOptionExpiries` first.
- `getAnnouncements` with no args gives the latest 20 of the market. `getBoardMeetings` with future dates is the results calendar.
- `listResultFilings` links to the filed statements and holds no figures. For the figures use the site screener or stockanalysis (`exchange=nse`).
- In `getReturns`, all values are percent, and `index...` fields are for the index named in `index`.

## Maintainer notes

2026-12-24, signed out, tier 1, after the close. The quote, search, option and index reads are the `/api/NextApi/...` requests of the new frontend (seen in a capture of the Infosys quote page and in its scripts); the filings and history reads are the `/api/...` requests of the filings pages.

Compared with values not used for learning: TCS price, day range, volume and delivered share from `getQuote` equal its row in `getPriceHistory`, a separate endpoint, and Stock Analysis' NSE quote; the last price of the NIFTY IT members equals `getQuote` for TCS.

What failed: the old `/api/quote-equity` answers 403 (Akamai "Access Denied") and `/api/equity-stockIndices`, `/api/option-chain-indices` and `/api/search/autocomplete` answer 404. `/api/results-comparision` still answers but stops at the December 2024 quarter, so it was left out. A headless Chrome is refused with an HTTP/2 error; the capture browser loaded the page. `/api/historicalOR/...` answered a range of three years and failed on one of seven.
