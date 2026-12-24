No account is needed. Paper licenses vary; check the license on each abstract page before reuse.

- For a review, use `countPapers` and `queryPapers` with the same arguments: category, submission dates
  and field search, with whole abstracts. Join fields with AND, OR and ANDNOT, such as
  `ti:diffusion AND abs:"protein design"`. Words without a field search everywhere. For the next page add
  `limit` to `start`. The `id` ends with the version, which `getPaper` accepts too.
- `searchPapers` is the website's search: 50 results at `start` 0, 50, 100 and so on, newest first
  unless `order` says otherwise (empty is relevance). Its abstract is a snippet that may end in "More".
- `getPaper` accepts modern ids such as `1706.03762` and older ones such as `hep-th/9711200`. `comments`,
  `journalRef` and `doi` can be absent. Authors are surname first there.
- `listNew` returns the latest announcement's new submissions, without cross-lists and replacements.
  `listRecent` covers the last five announcement days; `skip` takes multiples of 50. Titles and subjects
  there keep the page's labels ("Title:").
- arXiv asks for one request every three seconds, and calls keep to that.

## Maintainer notes

2026-12-24, logged out, tier 1. `verify arxiv` passed from a fresh home. Added `queryPapers` and
`countPapers` on arXiv's public API (`export.arxiv.org/api/query`, Atom read with an HTML recipe), paging
of `searchPapers`, and `skip` on `listRecent`. Existing names, arguments and fields are unchanged.

- Compared: "graph neural" in cs.LG has 9207 papers, 168 across all categories in January 2024. Held-out
  `au:hinton AND ti:capsules` returned six papers, including 1906.06818 (Stacked Capsule Autoencoders),
  with the abstract page's title and authors.
- `pace` is 3 s, which arXiv's API terms ask for; earlier work met HTTP 429 on search.
- Recipe selectors match lower-case tag names: `opensearch\:totalresults`, not `totalResults`.
- `listRecent` answers HTTP 400 to a `skip` that is no multiple of 50, so its paging is not declared
  (`verify` asks for the example's value plus one).
- Earlier work, 2026-11-01: the search page's enums were read from its form; a missing paper is a 404; an
  empty search shows a warning the recipe names.
