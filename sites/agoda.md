No account is needed.

- Chain: `findCities` gives `cityId` (take a row with `kind` City), `searchHotels` gives `hotelId`, `getReviewTopics` takes it.
- `searchHotels`: `total` is what the stay costs with taxes and fees, `totalBeforeTax` without, `night` one night before tax as Agoda's own page shows it. Give `nights` to match the two dates, and `today` as today's date, since Agoda prices by the day of booking and a wrong day gives wrong prices or none. Rows without a price are sold out for the dates.
- For the cheapest first use `sort` Price with `order` Asc. The default order favors places that pay Agoda more. Instant discounts shown to every visitor are included; member and coupon prices are not.
- `cancellation` NonRefundable or FreeCancellation, the latter until `cancelFreeUntil`, both for the cheapest rate.
- `listCityRates` is the average night in the city, before tax, for about the next half year; days without enough data are left out, and farther dates answer an empty list.
- In `getReviewTopics`, `liked` and `disliked` are percent of the mentions.

## Maintainer notes

### 2026-12-24, signed out

All tier 1: the site's own JSON requests, replayed with no cookie.

- `searchHotels` sends the search page's `citySearch` GraphQL query, cut by hand from 30 KB to the fields returned. In its variables the visitor id, search id, IP address and experiment list were blanked and the visitor's country set to US. The page's answer is 760 KB, this one 35 KB.
- Compared for Phuket, 10 to 13 March 2027, two adults: Patong Heritage Hotel, 8.1, and 33 USD a night before tax, and WOOVO, 8.4, equalled the rendered page. The page shows no total; `total` is the answer's `perBook.inclusive`, which is 3 nights plus the tax lines. Page 2 shared no hotel with page 1.
- `today` fills `bookingDate`. A day a month past still answered with slightly other prices, a year past answered nothing, so it could not be left fixed. An engine slot for the current date would remove the param.
- `nights` (`los`) set to 1 for a 3-night stay kept the prices but changed which hotels were listed.
- `AllGuestsReviewScore` is a valid sort that does not order by score, so it is not offered.
- Review texts arrive encrypted (`encryptedReviewData`) and were left alone.
- Examples expire: `listCityRates` reads March 2027, `searchHotels` October 2027 with `today` 2027-06-01. Move them before then.
