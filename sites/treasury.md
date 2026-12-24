No account or key is needed. Yields and rates are percents a year; debt is in U.S. dollars.

- `month` is `YYYYMM`. The answer is one row for each business day, oldest first, so the latest rate is the last row of the current month. Early in a month before the first business day it is empty: ask for the month before.
- In the yield curves `m3` is 3 months and `y10` 10 years. A maturity the Treasury did not publish that day is missing.
- `getBillRates`: `discount` is the bank-discount rate and `yield` the coupon-equivalent yield, the one to compare with notes.
- `getAverageRates` is what the government pays on debt already issued, at month ends. It is not a market rate.
- `getPublicDebt` and `getAverageRates` are newest first from `since` on; add 1 to `page` for more.

## Maintainer notes

2026-12-24, signed out, tier 1. The curves are the XML feed that home.treasury.gov links from its rates page; the debt reads are the keyless API of fiscaldata.treasury.gov.

Compared with values not used for learning: the 10-year yield on 1 December 2026 (5.06) equals FRED's DGS10.

XML is read with an html recipe: tag names must be lower case in its selectors (`d\:bc_10year`). The rates page itself fills its table with script. The API's auctions table had no results filled in and ended in October, so it was left out.
