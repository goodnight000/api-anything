No account is needed.

- `getGem` describes the latest version; `getVersion` any published one. `listVersions` leaves out yanked
  versions.
- An empty `licenses` list or null means the gem declares none.
- Dates are UTC. `downloads` in `getGem` counts every version, `versionDownloads` the latest only.
- Native gems have one row per `platform` in `listVersions`.
- `listReverseDependencies` returns names only, with no order. Popular gems have thousands: follow `more`.
- Known vulnerabilities are not here: use the `osv` site with ecosystem `RubyGems`.

## Maintainer notes

Verified 2026-12-24, logged out, all at tier 1, with the public rubygems.org API (v1, and v2 for one version).

- Compared: `getVersion nokogiri 1.15.0` with its rubygems.org page (May 15, 2023, MIT, 125,521 against 125,525
  downloads minutes later).
- Search pages hold 30; page 2 differs from page 1. The API gives no total.
