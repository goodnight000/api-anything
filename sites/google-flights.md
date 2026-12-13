No account is needed. One-way, 1 adult, economy only. No pagination. `priceCalendar` runs a
browser instance Google does not treat as automated; it needs no Google sign-in.

- The cheapest flight on a date can be in either `search` or `top`. "Cheapest flight next month" is
  one `priceCalendar` call per airport pair (for a metro area, one per airport: New York is JFK,
  LGA, EWR), then `search` and `top` for the cheapest date.
- In `search` and `top`, a metro code or city name covers all its airports, and each item's
  `from`/`to` says which one. An ambiguous city name is resolved the way Google's search box
  resolves it.
- `priceCalendar`'s `pattern` refuses metro codes, but its list is not exhaustive: an unlisted metro
  code comes back empty.
- A date in the past or a place Google can't resolve makes `search` and `top` return `input`: check
  the date and places. `priceCalendar` returns the overlap of `[start,end]` with the page's window:
  a range outside it is an empty list.
- Repeated use needs no cookies. Too many calls bring Google's "unusual traffic" page: the call
  returns `rate` and the site rests. Wait `retryAfterMs`; don't refresh cookies. Send fewer calls:
  shortlist dates with `priceCalendar`, and reuse recent answers.

## Maintainer notes

Verified 2026-09-27, logged out, US IP, from a clean `API_ANYTHING_HOME`: `verify` passes, and live
calls covered airport, metro and city searches and 92-day calendars. Re-verified 2026-10-12 the same
way: `verify` passes.

| op | args | returns | tier |
|---|---|---|---|
| `search` | `origin`, `destination` (airport code, metro code or city name), `date` (`YYYY-MM-DD`), `currency` | Google's "other departing flights" list, one-way, sorted by price (about 5 to 30 items) | 1 (GET of the results page, about 1 to 1.6 s, 3 to 4 MB) |
| `top` | same | Google's "top departing flights" list (about 3 to 5 items) | 1 |
| `priceCalendar` | `origin`, `destination` (IATA **airport** codes only), `start`, `end` (`YYYY-MM-DD`) | the cheapest one-way fare for each departure date in `[start,end]` that the page's calendar covers: `{date, price}` | 3 (the page's own `GetCalendarPicker`, in the browser) |

```sh
api-anything call google-flights search origin=SFO destination=NYC date=2027-04-15
api-anything call google-flights top origin=BOS "destination=London" date=2027-04-22
api-anything call google-flights priceCalendar origin=SFO destination=JFK start=2026-12-15 end=2027-01-31
```

### Places

`search` and `top` put the args into the page's own free-text query,
`/travel/flights?q=Flights from {origin} to {destination} on {date} one way&hl=en-US&gl=US&curr=USD`,
and Google resolves them. Airport codes (`JFK`), metro codes (`NYC`, `LON`, `TYO`) and city names
(`New York`, `Tokyo`) all work.

`priceCalendar` sends the airport code in its own slot (`["JFK",0]`). Google encodes a city there as a
different entity (`["/m/02_286",4]`), so a metro code returns an empty calendar. The param
`pattern` refuses 3-letter codes that are metro codes (NYC, LON, PAR, TYO, CHI, WAS, and so on).

### Result fields

`search` and `top` read the results the page embeds (`AF_initDataCallback` `ds:1`: `[2][0]` is the top
list, `[3][0]` the other list). The JSPB paths are in `google-flights.json`. Each item:

| key | meaning | example |
|---|---|---|
| `airline` | airline names (several when the itinerary mixes carriers) | `["Delta"]` |
| `price` | one-way itinerary total in `currency` (default USD) | `209` |
| `from` / `to` | departure / arrival airport | `"SFO"` / `"JFK"` |
| `departureTime` / `arrivalTime` | local time `[h,m]`; a missing entry is 0: `[9]` = 09:00, `[null,56]` = 00:56 | `[13,50]` |
| `arrivalDate` | `[y,m,d]`; the departure date is the one you asked for | `[2027,4,16]` |
| `durationMinutes` | total duration | `333` |
| `via` | stop airports in order; **absent for a nonstop flight** | `["IAH"]` |

The page also has the carrier code, flight numbers, aircraft, layover minutes and a booking token
per item. Add them to `pick` in your copy of the spec if you need them. `priceCalendar` reads
`[0][0][2]` of the batchexecute payload, one `[date, null, [[null, price], token], 1]` per day;
`price` is missing on a day with no fare. Its `range` (`date`, from `start`, to `end`) cuts that
list to the caller's dates, inclusive.

### Known limits

- Round trips, cabins and passenger counts need their own ops.
- `search` and `top` are disjoint. Together they are the whole results page, and each costs one
  3 to 4 MB page download.
- `priceCalendar` returns the days the picker's visible calendar covers, about two months from
  today. It asks for that page's own full window and then cuts the answer to `[start,end]`: a
  `start` or `end` outside the window simply returns fewer dates, and an `end` past it returns none
  after the window. It does not send `start`/`end` as the request's window; Google answers any
  narrower window with batchexecute error 13.
- `GetCalendarPicker` answers HTTP 200 with `[["wrb.fr",null,null,null,null,[13]]]` (gRPC
  INTERNAL) when `x-goog-batchexecute-bgr` comes from a browser instance Google flags as automated,
  or when the request's date window is not the page's own. The `bgr` value belongs to the browser
  instance, not a Google account: a clean Chrome instance with no sign-in answers, and a flagged
  api-anything profile does not. In a normal Chrome, 57 dates (2026-12-06 to 2027-01-31) answered
  200 with no cookies or `at`; only a signed-in-looking `bgr` was needed. If calls answer `error`
  13, use a browser instance Google does not flag (`API_ANYTHING_CDP` to an everyday Chrome, or a
  fresh profile), not a Google login.
- The trigger opens the flights page without a date, so the picker shows its own current window. It
  waits for the Departure box, loads the page once more, waits again, presses Escape (an
  already-open picker would make the click close it), then clicks Departure, so the page fires
  `GetCalendarPicker` every run. The second load matters for an attached browser: api-anything
  opens its own fresh context, and the first picker request from a cold context can answer error 13
  until the page has settled its token. Repeated rapid calls can still hit Google's transient error
  13 waves; wait, or use a fresh browser instance. If a later `bl`/`bgr` lets plain HTTP work again,
  a spec update can lower `minTier`; until then tier 3 is the reliable path.
- The session tokens in the calendar's `f.req` (`json:/0/3`) and `f.sid` are session-scoped, not
  per-request signatures. The export's base64 warning refers to that token. It is issued to every
  logged-out visitor, not a credential.
- The example dates (`2026-12-15` to `2027-01-31`) go stale. Bump them into the picker's window
  before then, or `verify` returns no dates and fails.
- A date in the past or a place Google can't resolve makes `search`/`top` fall back to Google's
  Explore page, which has no results list. The call replays the example args once; they answer, so
  it returns `input`: check the date and places. A malformed date (`Oct 21`) is refused by the
  param's `pattern` before anything is sent.
- `search`/`top` quote in `currency` (ISO 4217, default `USD`); `priceCalendar` stays USD, with
  `curr=USD` in its page URL and the `x-goog-ext-259736195-jspb` header. EU consent wall untested.

### Throttling (issue #84)

Google's wall after many calls is a redirect to `/sorry/index`, which answers HTTP 429 with no
`Retry-After` ("Our systems have detected unusual traffic from your computer network. Please try
your request again later."), seen live on 2026-11-04. It classifies as `rate`, so the site cools
down for 3 minutes, and every op of the site answers from the cool-down without sending
(`test/sites.test.ts` pins this with a trimmed copy of that page). Rotating `NID`/`OTZ` does not
help and is not needed: the ops were verified with an empty jar. Only `SOCS`, the consent record,
could matter, behind the untested EU consent wall. A logged-out read redirected to
`consent.google.com` is `drift` there (an unfinished step is only named for signed-in ops), so a
report of a heal loop from the EU is the evidence to ask for.
