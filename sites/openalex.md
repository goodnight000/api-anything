No account is needed, but OpenAlex gives all callers without a key on one IP address a shared budget of
about 100 searches a day (lookups by id are free, lists such as citations cost a tenth of a search). When
it is spent, calls answer `rate` until midnight UTC.

- `searchWorks` and `countWorks` match title, abstract and full text. `countWorks` groups by year unless
  told otherwise and lists at most 200 groups; add the counts up for the total.
- Useful filters: `type:article`, `is_oa:true`, `is_retracted:false`, `cited_by_count:>100`,
  `authorships.countries:DE`, `primary_topic.field.id:27` (medicine). `|` between values means either.
- `listCitingWorks`, `listReferences` and `listRelatedWorks` take a `workId`. `getWork` also takes
  `doi:...` or `pmid:...` and returns the `workId`.
- `citationImpact` compares citations with works of the same field, year and type: 1 is average.
- Lists stop at 10,000 results. For more, split by date.

## Maintainer notes

2026-12-24, logged out, tier 1. `verify openalex` passed from a fresh home. All ops use the public API at
`api.openalex.org`. Cost seen in its `x-ratelimit-credits-used` header: 10 for a search, 1 for a filtered
list, 0 for a work, out of 1000 a day.

- Compared: W3035965352 (Array programming with NumPy) has 56 references, as many as `listReferences`
  finds, and 38,786 citations. DOI 10.1056/nejmoa2032183 is W3127371223.
- `cursor=*` answers page 1, but the next cursor is an HTTP 401 without a key, so ops page by number.
  Page 50 of 200 answers and page 51 is an HTTP 400.
- Its answers carry a `notice` asking agents to request a key by email. It is not returned.
