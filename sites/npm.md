These reads use the public npm registry and downloads API. Pass the plain package name as shown
on npmjs.com, such as `express` or `@nestjs/core`. The URL slot encodes the name.

- `searchPackages` defaults to `size=10` and `from=0`. Keep the query and size fixed and add
  `size` to `from` for each page. Stop at a short or empty page, or when npm repeats a page
  after its search window. Follow `more` for any truncated results before advancing the offset.
- `getVersion` takes an exact published version. `getLatestVersion` and the default for
  `getDependencies` use npm's `latest` dist-tag, which publishers can move.
- `getVersions` returns npm's `time` map. Version keys are publication records, which can
  outlive an unpublished release. `created` and `modified` are package timestamps. Long histories
  can hit the output cap. Follow `more` to retrieve the rest.
- `getPackage` answers a dependency check in one call: the current version, when it was published, its
  licence and `deprecated` (npm's notice, absent when it is not). `license` is a list for packages from
  before about 2015, which may name several.
- Dependency maps contain declared ranges or package specifiers. A missing map means the manifest
  omits that dependency group. Optional package metadata is omitted when npm has no value.
- Downloads are totals over the inclusive UTC dates returned by npm. Relative periods count
  available days of data. A missing package or version returns an input error.

## Maintainer notes

Verified 2026-12-07, logged out. All seven operations passed at tier 1 across 26 cases, including
`express`, `typescript`, and `@nestjs/core`.

| Operations | GET endpoint |
| --- | --- |
| `searchPackages` | `registry.npmjs.org/-/v1/search?text={q}&size={size}&from={from}` |
| `getPackage`, `getVersions` | `registry.npmjs.org/{name}` |
| `getVersion`, `getDependencies` | `registry.npmjs.org/{name}/{version}` |
| `getLatestVersion` | `registry.npmjs.org/{name}/latest` |
| `getDownloads` | `api.npmjs.org/downloads/point/{period}/{name}` |

Package metadata and history read the full registry document before picking fields, so very large
documents can hit the engine's 32 MiB response limit. Version and dependency reads fetch a single
manifest. The downloads operation accepts the four relative periods.

[Registry API](https://github.com/npm/registry/blob/main/docs/REGISTRY-API.md) ·
[Downloads API](https://github.com/npm/registry/blob/main/docs/download-counts.md)
