Signed-out public reads.

- `searchEvents` finds events by city, keyword and dates, 20 a page. City slugs are state or country, two hyphens, city: `ca--san-francisco`, `ny--new-york`, `united-kingdom--london`. Times are local to `timezone`. Ask for further pages until an empty list. Eventbrite fills a thin search with loosely related events, so read the names and `tags`.
- A search has no prices. For the price range pass `slug` to `getEvent`; its offers are advertised ranges, not a quote or a promise of seats.
- `listFeaturedEvents` is only the first shelf of a city's page (four to eight cards), and its `when` is the site's own label.
- For `getEvent` use the whole last part of an `/e/` address: title slug and number, without query parameters.
- Buying tickets and account actions are not covered.

## Maintainer notes

### 2026-12-24, signed out: search

`searchEvents` reads `search_data.events.results` in the `/d/<city>/<keyword>/` page's server data, at tier 1. The page echoes the filters it used (`date_range`, `page`), and for jazz in San Francisco, 10 to 20 January 2027, it counted 919 events. Held out: jazz in Seattle, 15 to 31 January 2027. All 20 events fell in the dates, and the names and times of the first cards matched the rendered page. The count sits beside the list, so the answer cannot carry it. The results have no ticket price field.

### Earlier

Verified 2026-10-26 UTC while signed out, with isolated `API_ANYTHING_HOME` directories and no personal cookie import or login. Actual frontend documents were captured using the repository's `bench/discovery/capture-document.mjs`. It permits only the requested GET document and aborts other requests. Raw evidence is ignored under `bench/explore/state/discovery/events-activities-r1/`.

Source homepage: https://www.eventbrite.com/ . Its city links supplied every browse route. The San Francisco page supplied all three event links below. Source and captured request URLs:

- https://www.eventbrite.com/d/ca--san-francisco/events/ , capture `cmvp2lkv0ec53fb`.
- https://www.eventbrite.com/d/ny--new-york/events/ , capture `cmvp2mi11f58f4d`.
- https://www.eventbrite.com/d/ca--los-angeles/events/ , independent third-input capture `cmvp2mx5cd464e3`.
- https://www.eventbrite.com/e/san-frans-largest-tech-startup-business-entrepreneur-networking-soiree-tickets-1976644210042?aff=ebdssbneighborhoodbrowse , capture `cmvp2n83ce723f7`.
- https://www.eventbrite.com/e/rb-and-ribs-sf-halloween-tickets-2001891472283?aff=ebdssbneighborhoodbrowse , capture `cmvp2nlj33a65c9`.
- https://www.eventbrite.com/e/fairmont-hotel-san-francisco-mega-halloween-party-tickets-1998382597143?aff=ebdssbneighborhoodbrowse , independent third-input capture `cmvp2oggr83686e`.

`listFeaturedEvents(city)` learned from San Francisco and New York, then replayed Los Angeles at tier 1. All four ordered event identities and all six fields matched its frontend capture after collapsing HTML display whitespace. `getEvent(slug)` learned from the first two event slugs above, then replayed the Fairmont slug at tier 1. All ten returned fields, including identity, dates, address, and offers, matched its independent frontend document exactly. Public checks cover the second and third inputs for each operation. The six example/check cases passed at tier 1 using the real `verifySite` harness with `maxTier: 1`.

Each exported operation also replayed its third input at tier 1 in its own initially empty home, without cookies or session refs. Export used the CLI with public examples retained. Direct `vetShared` with these notes returned zero errors and warnings. Shared registry checks are left to the coordinator.

A broader JSON-LD city listing was discarded: its online-event recommendations changed with client locale, so 28 of 32 Los Angeles identities matched while four differed. The exported recipe reads only the first desktop shelf. It does not claim the broader listing was reproduced.

On 2026-12-04 the first shelf started carrying the same `eds-l-pad-vert-16` padding class as the later shelves, so the old `:not(.eds-l-pad-vert-16)` exclusion matched nothing. The recipe now reads the first grid after the page's lead-in (`.main-content > div:nth-child(2)`), which returned that first shelf on New York, Los Angeles, San Francisco, London, Sydney and Mumbai: four events in the first three, eight in Sydney and Mumbai, with every field filled.
