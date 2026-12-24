Signed-out flight status. No account.

- Flight numbers need the airline's three-letter code: BAW286 for BA286, UAL1 for UA1, DAL1 for DL1, AFR for Air France, DLH for Lufthansa, RYR for Ryanair, EZY for easyJet. `listRouteFlights` returns numbers in that form, so start there when unsure. Two-letter codes can match a private flight and are refused.
- `getFlight` and `listFlightDays` give times as Unix seconds at the gate, with the airports' time zones beside them. `departsActual` missing means it has not left. Delay is `Expected` or `Actual` minus `Scheduled`.
- `status` is a word such as `arrived` or `airborne`, and empty for a flight not yet active. `number` is the ticket number (BA286).
- `listRouteFlights` covers about four days around today with local clock times, and is not a timetable for later dates. For fares and future days use a flight search such as kiwi.

## Maintainer notes

### 2026-12-24, signed out

All three read data embedded in the public pages, at tier 1: `trackpollBootstrap.flights` and its `activityLog` on `/live/flight/<ident>`, and `FA.findflight.resultsContent` on `/live/findflight`.

- Held out: DAL1 (JFK to LHR): gates B26 and 3, terminals, scheduled and actual gate times equalled the rendered page. LHR to CDG: flight numbers, order, aircraft and status of the first rows equalled the rendered list.
- `DL1` opened an old private flight from Cardiff to Waterford, hence the three-letter pattern.
- The airport page (`/live/airport/<code>`) answers too, but its boards are HTML tables of the next 20 or so movements; not made.
- Alaska and other flights carry several code-share numbers; only the operating one is returned.
