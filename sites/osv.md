No account is needed.

- To audit a project, send every pinned package in one `queryBatch` call (up to 1000), then read each
  returned id with `getVulnerability`. For one package, `queryPackage` gives the details directly.
- Ecosystem names are case sensitive (`npm`, `PyPI`, `crates.io`). Maven names are `group:artifact`,
  Packagist names `vendor/package`, Go names the module path.
- `queryPackage` answers an empty result when nothing is known to affect that version. It answers the
  same for a package that does not exist, so check the spelling.
- `fixedIn` lists the fix of every affected range and package of the advisory, so it can repeat a version
  or name another release line. `getAffected` ties each fix to its package.
- `severity` is the advisory's word (LOW, MODERATE, HIGH, CRITICAL) and can be missing; `cvss` is the vector.
- Ids that start with `MAL-` are malicious packages.
- `searchVulnerabilities` returns 16 a page, newest first. When there are more, its last item holds only
  `after`: pass it as `after` for the next page.

## Maintainer notes

Verified 2026-12-24, logged out, all at tier 1. The four `api.osv.dev/v1` operations are OSV's own keyless
API; `searchVulnerabilities` reads the HTML of `osv.dev/list`.

- Compared: `getAffected` and `getVulnerability` for `PYSEC-2021-66` with its osv.dev page (jinja2, fixed in
  2.11.3, same aliases and dates). `lodash` answers 10 advisories with no version and 4 for 4.17.20.
- `/v1/query` answers `{}` for no vulnerabilities, so `queryPackage` uses an embedded regex that reads either
  the `vulns` list or the empty object. It returns `{}`, not `[]`, in that case.
- `page=2` on the list is ignored; the site pages with `after`. HTML recipes cannot fill `paging.next`, so the
  cursor is returned as an item.
- The API's own `next_page_token`, for packages with very many vulnerabilities, is not covered.
