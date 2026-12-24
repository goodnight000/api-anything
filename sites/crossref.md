No account is needed. Metadata is what publishers deposited, so fields are often missing: abstracts for
most works, and references for some publishers.

- `searchWorks` matches any word, so a long query returns many loose matches ranked by relevance. With
  `sort=is-referenced-by-count` the loose matches come first: keep the query short, or use `filter`.
- Useful filters: `type:journal-article`, `has-abstract:true`, `issn:0028-0836`, `orcid:...`,
  `funder:100000002`, `is-update:true`. Repeat `type:` for several types.
- `published` is a list: year, month, day, as far as known. `abstract` holds JATS markup.
- `listUpdates` finds corrections and retractions of a work, including Retraction Watch's. In
  `getWork`, `updatedBy` says the same, and `updates` says which work this one corrects.
- `citedByCount` counts citations deposited with Crossref only. Crossref does not list the citing
  works: OpenAlex and Europe PMC do.
- `cursor` pages through any number of results; it expires after five minutes.

## Maintainer notes

2026-12-24, logged out, tier 1. `verify crossref` passed from a fresh home. All ops use the public REST
API at `api.crossref.org`, without a mailto.

- Compared: 10.1038/s41586-020-2649-2 (Array programming with NumPy); 10.1056/nejmoa2032183, whose 41
  references are the number Europe PMC lists; the 1998 Lancet paper 10.1016/s0140-6736(97)11096-0 with
  its 2004 correction and 2010 retraction. "glioblastoma" finds 66,926 works, 65,552 with a date.
- An empty `query.author` or `query.container-title` makes the API answer no results, and an empty
  `type:` is an HTTP 400, so those are not params. A trailing comma in `filter` is ignored.
- The date filter always goes out, so works with no publication date are left out.
- Searches take 3 to 5 s.
