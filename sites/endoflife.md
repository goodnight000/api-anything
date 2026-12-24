No account is needed.

- Products use the site's own names (`nodejs`, `postgresql`, `amazon-eks`). Find one with `listProducts`,
  whose `aliases` hold other spellings.
- A release is a cycle, not a full version: Node.js 20.11.1 is release `20`, Python 3.9.7 is `3.9`.
- `isMaintained` is the short answer. `eolFrom` is the date security support ends, `activeSupportEnds` the end
  of regular fixes, `extendedSupportEnds` the end of paid support. A date can be null when none is announced,
  and a field is missing when the product has no such phase.
- `latestVersion` compared with the installed version tells whether a patch is missing.

## Maintainer notes

Verified 2026-12-24, logged out, all at tier 1, with the site's public API v1.

- Compared: `listReleases redis` with endoflife.date/redis (8.12 to 8.6: release dates, support ends and latest
  versions agree). `getRelease ubuntu 22.04` was a held-out value.
- A full version such as `20.1.0` answers 404, recorded as a check.
