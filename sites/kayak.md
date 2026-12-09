Use the two route segments from a KAYAK URL such as
`/flight-routes/San-Francisco-SFO/Los-Angeles-LAX`. Include the city slug and the
airport or metro code. KAYAK's own route links give the canonical spelling.

`getRouteDeals` reads the featured round-trip cards on the route guide. The
first entry in each list of times, durations and stops is outbound, and the
second is the return. The dates appear as shown, without a year. Prices can
change. For specific travel dates or live availability, use KAYAK's flight
search.

`getRoutePrices` reads the guide's historical round-trip price chart when it
is available. Each price is the displayed median for that calendar month,
calculated from KAYAK's previous 12 months of data after trimming outliers.

## Maintainer notes

Verified signed out on 2026-12-09 UTC on Instabox. Both operations answered
at tier 1 with ordinary HTML request headers. Both send GETs to
`www.kayak.com/flight-routes/{origin}/{destination}`. The date-specific
`/flights/` page redirected to `/sitecaptcha.html` and asked the browser to
confirm it was a real user. The public route guides were accessible directly.

Learned from San Francisco to Los Angeles and New York to Miami. On the
held-out Boston Logan to Chicago route, six of ten round-trip cards matched
across independent reads on dates, airline, price, times, durations and stops.
The other cards differed between reads. All 12 historical prices matched the
page's dataset. The visible text identified January at $198, November at $344
and October at $340, matching the cheapest and two most expensive values.

The same-airport route returned a 404 page that the CLI classified as rate.
The San Francisco to Oakland guide had deals but no historical chart. Its
missing-chart call classified as auth. No stable empty check was recorded.
