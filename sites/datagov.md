No account is needed. The catalog lists datasets of federal, state, county and city government. It links to
files on the publishers' own sites and does not hold the data.

- `searchDatasets` gives no total. Page with `cursor`. `org` takes a slug from `listOrganizations`,
  such as `noaa`, `nasa` or `census`.
- `getDataset` returns `files`, each with `downloadURL` or `accessURL`, `format` and `title`. A link can be
  a web page or an API rather than a file.
- `modified` is the publisher's date, sometimes a repeat interval such as R/P1Y.
- `popularity` is the site's own view count.

## Maintainer notes

2026-12-24, logged out, tier 1. `verify datagov` passed 11 of 11 from a fresh home. All ops use the catalog's
public API, `https://catalog.data.gov/api/v1`. The older CKAN API (`/api/3/action`) is gone (HTTP 404).

- Compared: "water" returns the California public water system dataset first, as the site's search does.
  Held-out `electric-vehicle-population-data` returned its files.
- An empty `after` is an error. The `cursor` default is an `after` value above every score, which gives
  page 1. It works for the three sort orders offered, not for sorting by title.
