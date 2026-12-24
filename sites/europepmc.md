No account is needed. Europe PMC holds PubMed, PubMed Central, preprints (bioRxiv, medRxiv and others),
agricultural abstracts and NIH books.

- Every article has a `source` and an `id`, and the other operations take both. `source=MED` with a PMID
  is the default; preprints are `PPR`.
- Query fields: `TITLE:`, `ABSTRACT:`, `AUTH:"Smith J"`, `JOURNAL:`, `OPEN_ACCESS:y`, `SRC:PPR`,
  `PUB_TYPE:"randomized controlled trial"`, `HAS_ABSTRACT:y`. A plain word also matches full text, so
  counts are larger than PubMed's.
- `isOpenAccess` is Y or N. `pmcid` goes to the `pubmed` site's `getFullText`. Abstracts hold HTML tags.
- `listCitations` includes citing preprints. References that Europe PMC could not match have no `id`.
- The service can be slow: searches took 1 to 28 s here.

## Maintainer notes

2026-12-24, logged out, tier 1. `verify europepmc` passed from a fresh home. All ops use the public REST
service at `www.ebi.ac.uk/europepmc/webservices/rest`.

- Compared: 33567185 with 41 references, first Garvey 2016 in Endocr Pract, and 4,223 citations; the most
  cited semaglutide trial is 27633186 (SUSTAIN-6). "glioblastoma" finds 248,790 records, as does the
  API the website calls. The page itself showed no results that day, only a notice of problems.
- Left out: `/<pmcid>/fullTextXML`. The same article took 4 s and then 40 s, past the 30 s limit, and a
  missing id is a bare HTTP 500. `pubmed.getFullText` reads the same articles in under a second.
