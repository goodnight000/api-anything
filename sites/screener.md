No account is needed. Use the `company` that `searchCompanies` returns, unchanged: `TCS/consolidated` is the group, `TCS` the parent alone. A company with standalone figures only (`TATAELXSI`) still has a `/consolidated` page, but its numbers stop years ago, so check the period labels.

- Statement amounts are in crores of rupees (1 crore = 10 million), EPS in rupees, `%` rows in percent. The first row says consolidated or standalone.
- The first row without a `label` holds the period of each column: `p1` is the oldest, `TTM` the trailing twelve months. An empty string means the site shows nothing there. A `+` in a label is the site's expand button.
- Numbers use Indian digit grouping: `8,95,440 Cr.` is 895,440 crore.
- `getCompany`: `priceAsOf` gives the day of the price and has no year; `ratios` and `growth` are the site's own text lines.
- `getScreen`: the first row counts the results, the second names the columns `c1`, `c2` and so on. Screens differ after the first nine columns. 25 companies a page. Writing your own query, and sorting, need an account; for a free-form screen use the site stockanalysis (`country-is-India` covers only Indian shares listed in the U.S.).
- `getHistory`: each point is `[date, value]`, prices in rupees. `consolidated` picks the figures behind a valuation measure.

## Maintainer notes

2026-12-24, signed out, tier 1. Company pages are server-rendered; the search and chart reads are the site's own JSON.

Compared with ITC, not used for learning: every cell of its balance sheet, cash flow, ratios, quarterly results, yearly results and shareholding equals a separate parse of the page. The page's hidden `Sales growth` row is left out, as the engine skips elements the page does not show. TCS's 24 December price equals NSE's.

What failed: `/screen/raw/?query=`, `/results/latest/` and any `sort` on a screen send a signed-out visitor to the register page. `/api/company/<id>/peers/` answers 405. Columns are one field each because an `all:` field drops empty cells, which shifted the rest of the row. `%2F` inside the company segment is accepted by the site, which lets one param carry `SYMBOL/consolidated`.
