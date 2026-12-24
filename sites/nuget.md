No account is needed. Package ids work in any letter case.

- `getPackage` and `getVersion` return one item read from the package's page. `deprecation`, `alternative` and
  `vulnerability` are missing when the page shows no such warning. `advisories` and `severities` are in the
  same order.
- `getVersion` and `listDependencies` with a version that was never published show the latest one instead: compare the
  `version` that `getVersion` returns with the one you asked for.
- `listVersions` has the 20 or so newest versions with dates and warnings, prereleases included. `listAllVersions`
  has every version, but only downloads.
- Download counts from pages are short text (`10.3B`); those from searches are numbers.
- `license` is the page's label: an expression such as `MIT license`, or `License Info` for a custom one.
- `listDependencies` has one row per target framework; `packages` and `ranges` are in the same order.

## Maintainer notes

Verified 2026-12-24, logged out, all at tier 1. Search uses the endpoint nuget.org's service index names
(`azuresearch-usnc.nuget.org`); the rest reads nuget.org pages.

- Compared: `Dapper` (2.1.100, Apache-2.0, 883.6M total, 4.6M current) with its page; `WindowsAzure.Storage`
  returns its deprecation and `Azure.Storage.Common`; `Newtonsoft.Json 12.0.3` its one high advisory.
- The registration API splits a large package over several files, so nuget.org pages were used.
- The page's "Load more" (`/packages/<id>/<version>/versiontable`) answered 404 to a direct request.
- `totalHits` is in the search response, but a list operation cannot return it beside its items.
