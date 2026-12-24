No account is needed. Data are CC BY 4.0.

- Find a code with `listIndicators` by topic, or use a common one: NY.GDP.MKTP.CD GDP in US dollars,
  NY.GDP.PCAP.PP.CD GDP per head at purchasing power, NY.GDP.MKTP.KD.ZG growth, SP.POP.TOTL population,
  FP.CPI.TOTL.ZG inflation, SL.UEM.TOTL.ZS unemployment, SP.DYN.LE00.IN life expectancy.
- `getIndicator` returns a null `value` for years without data. `latestValues` skips those, so countries
  can have different years.
- `countries=all` includes regions and income groups. `listCountries` marks those with region "Aggregates".
- `listIndicators` covers the World Development Indicators, about 1,500 series.
- `searchDocuments` returns `total` and `documents`, an object keyed by document id.

## Maintainer notes

2026-12-24, logged out, tier 1. `verify worldbank` passed 13 of 13 from a fresh home. The ops use the public API
`api.worldbank.org/v2` and `search.worldbank.org/api/v2/wds`. The website data.worldbank.org shows a
Cloudflare challenge to plain HTTP and is not used.

- Compared: Brazil's GDP is 2,185,821,610,689 for 2024 and 2,279,920,092,492 for 2025; health has 240
  indicators.
- The API answers `[page, rows]`, so recipes read `[1]`. A wrong indicator is an HTTP 200 with a message.
