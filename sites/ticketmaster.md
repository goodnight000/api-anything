Signed-out reads from Ticketmaster's US site.

- `searchEvents` takes one text: an artist, team, genre or venue, plus a city word to stay near one city (`comedy Chicago` also brings its suburbs). There is no separate city or distance filter.
- Lists hold 20 events. Ask for `page` 1, 2 and so on until an empty list.
- `startDate` is UTC: use `timeZone` for the local date, since an evening show in the US falls on the next UTC day. The date filters are local days.
- Prices, fees and seats are not here: event pages ask for an identity check. `soldOut`, `cancelled`, `postponed`, `rescheduled` and `tba` (time not announced) are the site's flags. Some `url` values lead to partner sellers.
- `artistId` and `venueId` can be missing for partner events. Buying, queues and presale access are not covered.

## Maintainer notes

### 2026-12-24, signed out: dates, order, pages, venues, artists

- `searchEvents` keeps `q` and its fields. New: `startDate`, `endDate`, `sort`, `page` (query params the page itself reads), and ids for the two new lists. For `jazz`, the total went from 4,148 to 381 with a ten-day window; `sort=date` put today first; page 1 shared no event with page 0. `city`, `location`, `lat`/`long`, `latlong` and `geoHash` in the address are ignored.
- `listVenueEvents` and `listArtistEvents` read the `venueEvents` and `artistEvents` queries in the page's Redux state. `/venue/<id>` and `/artist/<id>` answer without the name slug. A venue page also holds a second `venueEvents` list for the current weekend; the pattern skips it.
- Held out: `comedy Chicago`, February 2027, by date. The titles, venues and local dates of the first twelve matched the rendered search page, in order.
- `/api/search/events`, which the page calls for more results, answers 500 to a plain request. An event page answers 401 with an identity check ("Let's Get Your Identity Verified"), so ticket prices were not attempted.
- The totals (`total`) sit beside the list in the page state, so a list answer cannot carry them.

### 2026-10-26, signed out

`searchEvents(q)` was learned from document captures of Metallica and Hamilton searches. A held-out Eagles replay matched an independent reading of the page: all 20 ids and 13 fields. Relevance order changes between requests.
