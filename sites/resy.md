No account is needed. Resy is strongest in US cities, with some places abroad.

- Chain: `searchTables` around a point (take a hotel's or station's latitude and longitude) gives `venueId`, `slug` and `city`. `getVenue` takes `slug` and `city`; `getCalendar` and `getTimes` take `venueId`.
- `times` are the free tables on that day, in the restaurant's local time; no `times` means none free for that party, or a place that only lists itself. Tables can go within minutes, and many restaurants release days a few weeks ahead at a fixed hour, which `getVenue`'s `notes` often say.
- `priceLevel` runs from 1 (cheap) to 4. `notes` and `noteKinds` pair up in order.
- `deposit` and `cancelFee` are per booking as the restaurant sets them, in local currency, and null when there is none.
- `score` is out of 5 and can be a default when `scores` is 0.
- Booking, waitlists and accounts are not covered.

## Maintainer notes

### 2026-12-24, signed out

The web app's own JSON requests to `api.resy.com`, at tier 1. `authorization` is the site-wide `ResyAPI` key every visitor's page sends, kept as a public constant; no sign-in token is sent.

- Held out: Niu B Sushi & Noodle Bar, Chicago, 21 January 2027, party of four. The free times equalled the rendered venue page's. `partySize` 4 in place of 2 changed the times' table sizes. Around the Empire State Building with a 3 km radius every result was in Manhattan.
- `searchTables` is a POST that only searches. `order_by: availability` puts places with free tables first.
- The search page loads a reCAPTCHA script, which `capture` reports as a challenge, but none was shown. `/3/collection/suggestions` answers 419 signed out and is not used.
- `/3/location/config` lists Resy's cities with coordinates, but is 2 MB, so no operation reads it.
