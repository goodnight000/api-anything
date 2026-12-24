No account or API key is needed. Find the ID with `searchSeries`, for example UNRATE (unemployment), CPIAUCSL (consumer prices), GDPC1 (real GDP), DGS10 (10-year Treasury yield), FEDFUNDS.

- `getSeries` is the quick answer: the title, the last five values with dates, when the series was updated, and `about`, which gives source, units, frequency and notes. Say the units and the date with any number.
- `getObservations` always returns the whole series, oldest first, as `[time, value]`. Time is milliseconds since 1970 at midnight U.S. Central time, and marks the start of the period. A long answer is cut before the recent end: ask for a coarser `frequency`, or read the rest with the answer's `resultId`.
- `units` are those of the published series. With `change` `pch` or `pc1` the values are percents. The last value at a coarser frequency can be an unfinished period.
- An unfiltered search also lists regional and discontinued series: check `coverage`.
- For daily Treasury yields of a month, the site treasury is shorter.

## Maintainer notes

2026-12-24, signed out, tier 1. Search and series pages are server-rendered. `getObservations` is the request behind FRED's own chart.

Compared with values not used for learning: UNRATE's last value (4.0, November 2026) is the same in the page and the chart data, and DGS10 on 1 December (5.06) equals the Treasury's own curve.

What failed: the chart request ignores its start and end dates (`cosd`, `coed`). `/data/<id>` puts only the first 1,000 rows in its table, so a date filter on it silently missed recent days of a daily series. `fredgraph.csv` takes dates but answers CSV, which no recipe reads. curl without an accept header hangs.
