No account is needed. These are registry records submitted by sponsors or other responsible
parties, not medical advice or a guarantee that a study is safe, suitable, or still recruiting.
Consult a healthcare professional and the study team before making decisions.

- For a full list, call `countStudies` first, then `searchStudies` with the same filters and `limit`
  up to 1000. There is no next page: when more than 1000 match, split the search by `status`, `phase`,
  `studyType` or `location`. Every filter is optional, but give at least one.
- `condition`, `term`, `intervention`, `location` and `sponsor` match synonyms, so "glioblastoma" also
  finds "GBM". A quoted phrase narrows that. `location` matches any site of the study, open or not.
- `phases` holds PHASE1 to PHASE4, EARLY_PHASE1 or NA. Studies in two phases match either.
- `enrollment` is a target until the study ends. Dates may be estimates, and may have only a month.
- In `getStudy`, `facilities`, `cities` and `countries` are separate lists whose positions may not line
  up. `listLocations` returns each site as one row. Contact names, phones and emails are left out.
- `getResults` answers only for studies with `hasResults: true`. In `values`, `groupId` points into `groups`.
- The registry limits how fast one address may ask, so calls go about one a second.

## Maintainer notes

2026-12-24, logged out, tier 1. All ops moved from the site's internal `/api/int/studies` to its public
API, `GET https://clinicaltrials.gov/api/v2/studies`, because the internal one answered HTTP 403 to
plain requests that day (bundled spec and curl alike). Op names, args and returned fields were kept;
`condition` became optional. Titles no longer carry highlight markup.

- Compared: glioblastoma has 2296 studies, 320 recruiting, 123 in phase 3, 20 recruiting with a German
  site. `searchStudies limit=1000` returned exactly the 320 that `countStudies` gives. Held-out
  NCT07251023 and NCT05904119 matched their records.
- Each filter changed the total on its own: `intervention=temozolomide` 663, `sponsor=Pfizer` 28,
  `location=Boston` with recruiting 28, `studyType=obs` 232, `results=without` 1874.
- Pace: ten `getStudy` calls at once, eight times in a row (76 requests in 76 s), met no 429 at one a
  second. The probe that met 429 had sent ten in one burst to the internal API.
- Paging: the API pages by `pageToken`, and answers HTTP 400 to an empty one ("Incorrect pageToken
  format"). A spec sends an empty cursor for page 1, so paging cannot be declared.
- `filter.overallStatus=` empty matches nothing, so the default lists every status. An empty
  `filter.advanced` is a 500. Empty `aggFilters` parts are ignored.
