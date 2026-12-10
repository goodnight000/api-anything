Public reads from `api.github.com` work without a token. Use `github` for the website's repository
and file views, language percentages, profiles, filtered issue and PR lists, and trending.

- List and search operations accept one-based `page` and `perPage` (1–100, default 10). Increment
  `page` with the same arguments for another page. GitHub sends navigation in the HTTP `Link` header,
  so these numbered specs have no automatic `nextPage`. Search returns up to 1,000 matches per
  query. Counts and the incomplete-results flag remain in the upstream response.
- `searchIssues` can find issues and pull requests. A `pullRequestUrl` identifies a pull request.
  Use `is:issue` or `is:pr` to filter explicitly. A merged PR has a closed `state` and `merged: true`
  in `getPullRequest`.
- `listIssueComments` reads the conversation on an issue or a PR. Inline review comments use
  a different endpoint. `searchCommits` searches commits indexed on default branches.
- Anonymous quotas are IP-based (60 core requests/hour and 10 search requests/minute). GitHub can
  also throttle bursts. The REST operations share a cooldown separate from the `github` website.
- A missing or private resource can return 404. GitHub may reject semantically invalid searches
  or a page outside its search window. Narrow the query or request fewer results for large answers.

## Maintainer notes

The REST operations were verified anonymously at tier 1, using GETs on `api.github.com` with
`X-GitHub-Api-Version: 2022-11-28`. On 2026-12-09, `api-anything verify github-rest --strict` passed
18 cases from a clean home (17 live tier-1 cases and one local invalid-page check). That included
all eight examples, a second page for every paged operation, an empty search and a non-PR number.
Their triggers open the documented endpoint directly. GitHub's
web frontend cannot recapture these requests, and a change to a REST contract needs a spec update.
See [search](https://docs.github.com/en/rest/search/search),
[pagination](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api)
and [rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api).

### Compatibility review

The current `github` spec grew out of [#82](https://github.com/goodnight000/api-anything/pull/82),
[#92](https://github.com/goodnight000/api-anything/pull/92) and
[#95](https://github.com/goodnight000/api-anything/pull/95). Its page recipes and API alternatives
have different output contracts. A companion site also keeps its quota from blocking the existing
website operations. The native request layout and offline fixtures follow [#228](https://github.com/goodnight000/api-anything/pull/228).

| Existing operation | Observed API difference |
|---|---|
| `searchRepos` | REST returns plain descriptions and uses the anonymous Search quota. The website fields include highlighted snippets. |
| `getRepo` | REST returns expanded repository metadata, but no published-release count on this endpoint. |
| `listIssues` and `listPullRequests` | Repository issues can include PRs. The list endpoints use discrete filters and lowercase states. Existing calls take the website's full query and expose its state enums. |
| `listDirectory` | The REST Contents API accepted an encoded nested path with a historical tag. Its directory type was `dir`. The website returned `directory` for the same entry. REST has a 1,000-entry directory limit. |
| `getFile` | REST returned Base64 content for a small text file. Its raw media type returns bytes. The existing operation returns text lines, with website behavior for binary or oversized files. |
| `listReleases` | REST returns body Markdown and a prerelease boolean. The website returns a displayed label and the rendered first paragraph. |
| `getUser` | REST returns numeric counts and leaves out pinned repositories. |
| `getIssue` | The REST Issues API can return a PR and has lowercase states. The existing operation selects the issue page's data. |
| `getLanguages` | REST returns bytes by language. The website returns rounded percentages and can include an Other group. |
| Trending | Keep the website lists for both repositories and developers. GitHub's official REST reference has no equivalent list. |

Anonymous requests to the contributor and commit listing endpoints returned populated results.
Those endpoints also have distinct empty-repository responses (204 and 409, respectively), which
these JSON recipes cannot turn into an empty list. Commit search is available here. Code search
requires authentication.
