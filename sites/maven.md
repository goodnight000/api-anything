No account is needed. Search and `listVersions` open central.sonatype.com in Chrome; the other operations are
plain HTTP.

- `listVersionNumbers`, `getPom` and `listDependencies` take the group as a path: `com.google.guava` becomes
  `com/google/guava`.
- `publishedMs` is Unix time in milliseconds. `dependents` counts artifacts on Maven Central that use it.
- A POM inherits from its parent. An empty `licenses`, a missing `version` or a `${property}` means the value is in
  the parent: call `getPom` again with `parentGroup` (as a path), `parentArtifact` and `parentVersion`.
  `listVersions` has the resolved licence.
- `listVersions` and `latest` can include alpha, beta and release candidate versions.
- `movedTo` means the artifact was renamed.
- For known vulnerabilities use the `osv` site with ecosystem `Maven` and name `group:artifact`.

## Maintainer notes

Verified 2026-12-24, logged out. `searchArtifacts` and `listVersions` run at tier 2: the site's
`/api/internal/browse` requests answer 403 to plain HTTP and 200 inside its page. The others read
`repo1.maven.org` at tier 1.

- Compared: `listVersions org.slf4j slf4j-api` with the request its versions page sent (same first five), and the
  `guava` 33.8.0-jre POM with the file.
- `search.maven.org/solrsearch` still answers but is stale (guava ends at 33.4.8 there, 33.8.0 on the site), so it
  is not used.
- XML is read with the HTML recipe: tag names in selectors must be lower case.
