No account is needed. NVD allows 5 requests in 30 seconds without a key, so calls are spaced 6 seconds
apart. For the packages of a project use the `osv` site: it matches package names and versions.

- Searches list the oldest CVE first. For recent ones use `searchCvesByDate`, whose window is at most 120
  days. Dates are UTC and written in full, such as `2026-12-01T00:00:00.000`.
- `severity` in the filter is the CVSS v3 rating. The returned `score` and `severity` are the newest CVSS
  version the record has (4.0, then 3.1, 3.0, 2.0), so they can differ from the filter. Both are missing until
  a CVE is scored.
- `exploitedSince` is the day CISA added the CVE to its known exploited list. Missing: not on the list.
- For the CVEs of one product version, take `cpeName` from `searchProducts`, then `searchCvesByProduct`.
- `getAffectedProducts` with no version bounds means exactly the version in `cpe`.

## Maintainer notes

Verified 2026-12-24, logged out, all at tier 1, with NVD's public API 2.0 on `services.nvd.nist.gov`.

- `nvd.nist.gov/vuln/detail` answered a 2.6 KB script page to curl and to a Chrome capture, so no value was
  compared with the rendered page. `CVE-2023-44487` (7.5 HIGH, exploited since 2023-10-10) and `CVE-2024-3094`
  (10, xz 5.6.0 and 5.6.1) were checked by hand for plausibility only.
- Every optional param was changed alone and changed the answer.
- Empty `pubStartDate` and `pubEndDate` answer 404, so the date window is its own operation with required dates.
  Empty `keywordSearch` and `cvssV3Severity` are ignored by the server.
- The total (`totalResults`) is in the response, but a list operation cannot return it beside its items.
