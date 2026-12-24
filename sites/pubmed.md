No account or key is needed. Abstracts may be under publishers' copyright. This is literature, not
medical advice.

- A review: `searchArticles` (total and PMIDs), then `getArticles` with up to 50 PMIDs per call. Long
  answers are cut: ask for about 10 at a time to read whole abstracts. Then follow `listCitedBy`,
  `listReferences` and `listSimilar` from the papers you keep.
- `interpretedAs` shows how PubMed read the query, and `warnings` names words it did not find. A date
  filter is part of that text. `start` cannot pass 9999: split a larger search by date.
- `authors` are last names, and `groupAuthor` is a study group. `abstract` is one entry per section, in
  the order of `abstractSections` (empty when the abstract has no headings).
- `registryIds` often holds the trial's NCT number, which ClinicalTrials.gov takes.
  `retractedOrCorrectedBy` names retraction, erratum and concern notices.
- `listCitedBy` counts only citing articles that PubMed Central holds. It and `listSimilar` answer
  `input` when an article has none. `listReferences` is empty for many records.
- `getFullText` works for open-access articles; others answer `input`. Section text runs together with
  its headings and figure captions.

## Maintainer notes

2026-12-24, logged out, tier 1. `verify pubmed` passed from a fresh home. All ops use NCBI's public
E-utilities (`eutils.ncbi.nlm.nih.gov`), which allow three requests a second without a key; the default
pacing of one a second stays under that.

- Compared: 33567185 (STEP 1, N Engl J Med 2021;384:989-1002) with its title, 14 authors, four abstract
  sections and DOI, the volume, pages, DOI and NCT number also on its rendered page; 9500320, which shows
  "Retracted Publication" and its notices; 32015507 with 16 references. "glioblastoma" finds 70,818
  articles. The site's own count was not compared: its search page showed reCAPTCHA.
- The website answers plain HTTP with a cookie check (`?format=pubmed`) and PMC with reCAPTCHA, so
  neither is used. `pubmed_pubmed_refs` links no longer answer, so references come from the record.
- XML is read with HTML recipes, which match lower-case tag names.
