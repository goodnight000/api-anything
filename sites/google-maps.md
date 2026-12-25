Signed-out Google Maps, English with US context. No account.

- Chain: `searchPlaces` or `searchNearby` returns `featureId`, which the other place operations take. For one known place use `findPlace` with its name and city; it answers only when the text names exactly one place, else use `searchPlaces`.
- Search lists 20 places at a time: pass `offset` 20, 40 and so on until a call answers `input` (no more). City words rank results, they do not limit them. To keep to an area use `searchNearby` with a point and a `span` in metres.
- `openNow` is the text Maps shows ("Open · Closes 9 PM") at the time of the call, in the place's own time zone. `getOpeningHours` gives seven dates as [year, month, day], with a holiday `note`.
- `getReviews` gives the five reviews Maps shows first, not the newest. `getReviewTopics` and `getRatingCounts` cover all of them. Sorting and further reviews need a signed-in page.
- `getDirections` leaves now. `mode` 0 is driving, 1 cycling, 2 walking, 3 public transit. `durationInTraffic` and `trafficRange` come with driving; `departs`, `arrives` (local time), `fare` and `lines` with transit, and `fare` only where the agency publishes one.
- Price level and popular times are not in the signed-out answers.

## Maintainer notes

### 2026-12-24, signed out: from one operation to nine

All tier 1, over plain HTTP, with no cookie, session value or browser-integrity header.

- `searchPlaces` keeps its name, `query` and fields. New: `offset` (`!8i` in `pb`), `featureId`, `neighborhood`, `phone`, `openNow`, `summary`. Coffee San Francisco at offsets 0 and 20 shared no place.
- `searchNearby` adds the viewport `!4m8!1m3!1d{span}!2d{lng}!3d{lat}`. The same query around San Francisco and Manhattan returned only places there; a 60 km span spread over the whole of New York. Compared with the rendered page for sushi at 47.6205,-122.3493: the places shared (Moontree, 4.7 from 1,129) had equal ratings, counts and hours text. The order differs, since the page fits its own viewport.
- Place operations send the page's own `/maps/preview/place` request by feature ID. For the held-out Space Needle, rating 4.6, 60,407 ratings, the Christmas Eve note, closing time and the topic counts (glass floor 1661, revolving restaurant 480, monorail 149, rotating floor 469) and the first three reviews all equalled the rendered page.
- `findPlace` has the same page as `searchPlaces`. Its trigger says `?hl=en`, which changes nothing on the page, so that a pasted search address is `searchPlaces` alone. Keep it: 0.12.0 calls nothing when two reads share a page.
- `getDirections` sends the page's `/maps/preview/directions` request without its session token. Held out: Union Station Chicago to O'Hare by transit gave 53 min, 2:50 to 3:43 PM, CTA Blue Line and 47 min, 3:25 to 4:12 PM, NCS and ATS, equal to the rendered page. Mode numbers were read from the page's own mode buttons. The public transit answer is empty unless `!15m1!7e81` is present.
- Failed: `/maps/rpc/listugcposts` (more reviews, sort by newest) answers 403 signed out. Neither a feature ID nor a place ID works as a search query. A single place's payload is a positional array, which `pick` maps over item by item, so its fields cannot be named: details by ID are therefore split into list operations, and `findPlace` reads the one-item list the search answer holds.
- `pb` values cannot hold `!`, hence the pattern on text params.

### 2026-10-26 to 2026-11-01, signed out

`searchPlaces` was learned from genuine frontend captures (coffee San Francisco, pizza New York, museums in Chicago) of GET https://www.google.com/search with `tbm=map`; it holds no cookie, credential slot or browser-integrity header. The answer is XSSI-prefixed positional JSON, the batch at `[64]` with each place at `[1]`. A Chicago replay matched all 20 rows and every field of a fresh capture. Fixed downlink and rtt headers can drift.
