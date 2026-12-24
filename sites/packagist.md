No account is needed. Packages are `vendor/package`, in lower case.

- `abandoned` is missing for a maintained package. When present it is the suggested replacement, or true when
  there is none.
- `getLatestRelease` gives the newest stable release with its licence and requirements. `listVersions` lists
  stable versions only; `require` names PHP and extensions (`ext-json`) beside packages.
- `affectedVersions` in `listSecurityAdvisories` uses `|` between ranges and `,` inside one. An installed version
  is affected when it falls in any range.
- `downloads` is a total in searches and `{total, monthly, daily}` in `getPackage`.

## Maintainer notes

Verified 2026-12-24, logged out, all at tier 1, with Packagist's public JSON.

- Compared: `guzzlehttp/guzzle` with its page (8.8.1 of 2026-12-17, 39,967 dependents, 23,443 stars, same
  requirements) and `twig/twig` advisories (38 on both).
- `search.json` with an empty `type=` answers 500, so searching by type is its own operation.
- `repo.packagist.org/p2` is minified: a version repeats only what changed from the one before. Only the first
  release is complete, so `listVersions` returns just version and date.
- An empty advisory answer is `{"advisories":[]}` and a filled one is an object; the embedded regex reads both.
