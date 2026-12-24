No account is needed.

- Chain: `findPlaces` gives the ids the flight searches take (`City:lisbon_pt` covers all its airports, `Station:airport:LIS` one) and the `slug` `getRouteDeals` takes.
- To find the cheapest day, give `searchFlights` or `searchReturnFlights` a date range and read the `departs` of the first rows. Each answer has up to 20 itineraries; narrow the range or stops to see others.
- `price` is the total for all `adults` in `currency`, without bags. `cabinBagPrices` and `checkedBagPrices` are what the first, then the first and second bag add for one traveller. Compare fares with the bags you need.
- Times are local. `arrivals`, `to`, `carriers` and `flights` have one entry per leg, so the last `to` is the destination and more than one entry means a stop. `selfTransfer` true: separate tickets, so the traveller collects bags and carries the risk of a missed connection.
- An empty list means no flight fits, or an id that does not exist.

`getRouteDeals` takes the two city slugs from a Kiwi.com `/en/cheap-flights/`
route URL. Use the full slug, including the country, such as
`san-francisco-california-united-states`. The page shows a selection of fares.
Prices and currency can change with the market and time. Departure times are
local. For a connecting trip, the final entry in `arrivalAirports` is the
destination. Open the search link for current availability and prices.

`getAirport` takes a three-letter lowercase IATA code, such as `lax`.
Coordinates are latitude and longitude in that order. Details depend on what
Kiwi lists for the airport.

## Maintainer notes

### 2026-12-24, signed out: dated flight search

The search page posts `SearchOneWayItinerariesQuery` and `SearchReturnItinerariesQuery` to `api.skypicker.com/umbrella/v2/graphql`. It answers at tier 1 with none of the page's `kw-*` token headers. The stored documents are cut down by hand from the page's 27 KB ones to the fields returned; they name the same operations and only read. Hidden-city and throwaway fares are switched off.

Held out: Porto to Madrid, 4 May 2027. With the page's market (`ca`) and CAD, the first five fares and departure times (51 at 17:50, 52 at 20:40, 53 at 20:10, 55 at 11:00, 55 at 07:00) equalled the rendered page. The default US market differed by up to CAD 3, hence the `market` param. Two adults cost twice one. A date range returned fares spread over its days. An unknown city id answers an empty list, not an error.

### Earlier

Verified signed out on 2026-12-09 UTC on Instabox. Both operations answered
at tier 1 with ordinary HTML request headers. The route page's first
`FlightCollectionSchema` supplies the fares. Kiwi's airport URL resolves by
IATA code. The request puts the code in both path segments so Kiwi redirects to
the canonical airport slug on the same host. A code with the second segment
omitted returned 404.

Learned fares from Los Angeles to New York and Miami to Chicago. The held-out
San Francisco to Seattle call matched all 12 fares in the independently read
page data. Six also matched the visible cards on price and airport codes. The
airport recipe was learned from the LAX and JFK tables. The held-out EWR call
matched the name, IATA and ICAO codes, location, coordinates, time zone and
website on Newark's public airport page.

The same-city route and unknown airport both returned HTTP 404 and the
"We wandered off the map" page. The CLI classified those as rate. No stable
empty check was recorded.
