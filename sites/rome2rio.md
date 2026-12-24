No account is needed.

- `searchRoutes` takes plain names (`Paris`, `Valencia, Spain`, `Lisboa Airport (LIS)`). A bare name goes to the best-known place, so add the country, or take `name` from `findPlaces`.
- Options come best first, `seconds` is door to door. Fares are the usual range for one adult in `currency`, not quotes for a date; `Drive` lists fuel cost estimates and may have no low or high. Fare fields are lists because a few options have several.
- `listOperators` names every company on any of the ways, so it is longer than one route needs. Check dates and buy with the operator, or use a site that prices dates (kiwi for flights, flixbus for buses).

## Maintainer notes

### 2026-12-24, signed out

The map page's own JSON requests, `/api/1.5/json/Search` and `/api/1.6/autocomplete`, answer at tier 1. `key` is a constant every visitor's page sends. The user and session ids the page adds are not needed.

- Held out: Barcelona to Valencia. The six options, their order and durations (train 2 h 55, bus 4 h 15, car ferry 14 h 45, rideshare 4 h 12) matched the rendered page, and so did the fare ranges when asked in CAD.
- The HTML pages answer a plain request with a Cloudflare challenge. An ordinary browser loads them; these operations do not need them.
- The answer is a set of tables joined by index (`routes[].segments` to `segments[].options` to `hops[]` to `carriers[]`). A recipe cannot follow an index, so no operation gives a route's legs with their operator and frequency.
