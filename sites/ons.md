No account is needed. Office for National Statistics data are under the Open Government Licence.

- `searchSeries` finds time series by default. Pass a result's `path` to `getSeries`. The same series can
  be in several datasets, with different paths and update dates.
- Well-known series: D7G7 inflation (CPI, 12 months), L55O inflation with housing (CPIH), MGSX
  unemployment rate, ABMI GDP, IHYQ GDP growth by quarter. Searching the id finds it.
- `getSeries` returns dates and values as separate lists in the same order. A series can lack monthly or
  quarterly values. Values are text, in `unit`.
- `getBulletin` takes the `path` of a result of type `bulletin`; its first section is the main points.
  Datasets and articles are links only: open `https://www.ons.gov.uk` plus `path`.
- `listReleases` shows upcoming releases unless `state` says otherwise. Its answer is null when no release
  matches.

## Maintainer notes

2026-12-24, logged out, tier 1. `verify ons` passed from a fresh home. Search is the site's own API,
`api.beta.ons.gov.uk/v1/search`; `getSeries` reads `/v1/data?uri=<path>`, the same record as the page's
`<path>/data`.

- Compared: D7G7 is 3.6 for November 2026, next release 20 January 2027. "inflation" finds 7,169 items,
  5,386 of them time series, and 80 upcoming releases. The November 2026 inflation bulletin says CPI rose
  3.6%, as D7G7 does.
- The page's address has the path in several segments, which one param cannot fill, so the API that takes it
  as a query value is used.
