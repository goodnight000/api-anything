Use the two route segments from a KAYAK URL such as
`/flight-routes/San-Francisco-SFO/Los-Angeles-LAX` for the two route operations. Include the city slug and the
airport or metro code. KAYAK's own route links give the canonical spelling.

- Hotels: `findPlaces` gives `cityId` (rows with `kind` city), then `listCityStays` lists the city's 10 to 20
  best hotels. `nightUSD` is the from-price a night the guide shows for the coming days and `lowest` its lowest recent one.
  Neither is for your dates: take a shortlist to a site that prices dates. `score` is out of 100.

`getRouteDeals` reads the featured round-trip cards on the route guide. The
first entry in each list of times, durations and stops is outbound, and the
second is the return. The dates appear as shown, without a year. Prices can
change. For specific travel dates or live availability, use KAYAK's flight
search, or kiwi for dated fares.

`getRoutePrices` reads the guide's historical round-trip price chart when it
is available. Each price is the displayed median for that calendar month,
calculated from KAYAK's previous 12 months of data after trimming outliers.

## Maintainer notes

### 2026-12-24, signed out: hotels

`listCityStays` reads `recommendedBestHotels` in the city hotel guide's page data at tier 1. `/x-Hotels.<cityId>.hotel.ksp` redirects to the real slug. `findPlaces` is the search box's own request. Compared with the visible text of the served Lisbon guide: all 16 hotels had the same price, score and review count. A held-out Kyoto call (20339 from `findPlaces`) answered 16 Kyoto hotels, but it was not compared with a rendered page: after about ten requests KAYAK began sending the browser to `/security/check` ("confirm that you are a real KAYAK user"), so no more pages were opened.

Dated hotel search (`/hotels/<place>/<in>/<out>/<n>adults`) loads here, but its rows come from `/i/api/search/dynamic/hotels/poll`: a POST that needs the page's `x-csrf` value and is repeated with a `searchId` until the search finishes. The first answer is empty and a plain request gets 401. One stored request cannot express that.

`getRouteDeals` had stopped answering: KAYAK's generated class names changed. Its selectors now use only the readable end of each name (`-price`, `-airline-name`, `-mod-large`), and the recorded answer in `test/fixture/sites/kayak.json` was trimmed again from the live page. Ten cards for San Francisco to Los Angeles and for New York to Miami. `pace` is 3 s because of the check above.

### Earlier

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
