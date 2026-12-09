`searchFlights` takes the two city slugs from a Kiwi.com `/en/cheap-flights/`
route URL. Use the full slug, including the country, such as
`san-francisco-california-united-states`. The page shows a selection of fares.
Prices and currency can change with the market and time. Departure times are
local. For a connecting trip, the final entry in `arrivalAirports` is the
destination. Open the search link for current availability and prices.

`getAirport` takes a three-letter lowercase IATA code, such as `lax`.
Coordinates are latitude and longitude in that order. Details depend on what
Kiwi lists for the airport.

## Maintainer notes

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
