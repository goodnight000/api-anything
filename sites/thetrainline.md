No account is needed.

- `origin` and `destination` are the words of a Trainline route address, `/en/train-times/paris-to-lyon`: lower case, hyphens for spaces, English city names (`milan`, `cologne`), or one station (`paris-gare-de-lyon`). A pair Trainline has no page for answers an error; try the city instead of the station.
- These are typical facts about a route, not a search for your date. `listDepartures` shows a few trains of one day within the coming week. Durations read as 3H2M.
- `getRoute`'s `operators` include bus companies on the route. `firstDeparture` and `lastDeparture` are local; some routes give only the clock time.
- Fares: `listRouteQuestions` has the cheapest advance fare in its answers, in the visitor's own currency, as HTML text. For fares on a date use the operator's site; `rome2rio` compares usual fares across trains, buses and planes.

## Maintainer notes

### 2026-12-24, signed out

All three read data embedded in the public route page at tier 1: `summary` and `timetableInfo` in `__STATE__`, and the FAQPage JSON-LD.

- Held out: Madrid to Barcelona. Fastest 3 h 2, average 3 h 18, 33 trains a day, first 06:09, last 20:30, 314 miles, and the first sample departures (09:22 to 12:39, 09:27 to 13:03, 09:59 to 13:24) equalled the rendered page.
- The site carries DataDome scripts, but neither a plain request nor the browser met a challenge on these pages. The dated journey search was not tried.
