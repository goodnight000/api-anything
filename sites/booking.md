No account is needed.

- Dates are `YYYY-MM-DD`, today or later. `adults` defaults to 2, in one room, with no children.
- A property is named by two parts of its URL, `/hotel/<country>/<hotel>.html`: `searchHotels`
  returns them as `country` and `hotel`, and the other operations take them.
- `searchHotels` returns the first 20 stays only, and `sort` and `filters` choose which. To see more,
  split the search with a price band in `filters` (`price=USD-50-100-1`, then `USD-100-150-1`;
  the band is per night). Booking.com's default order includes sponsored stays.
- The price is for the whole stay, not per night. The real total is `priceAmount` + `taxesExtra`
  (taxes and fees the price leaves out, 0 when it includes them). Both are in `currency`.
- `discounts` that name "Genius discount" are already in the price but need a free Booking.com
  sign-in; `priceBeforeDiscount` is the price without any discount.
- `rating` is out of 10.
- `getReviews` needs `country`, `hotel` and `hotelId` of the same property. `reviewedAt` is a Unix
  time in seconds; words matching `text` come back inside `<mark>`.
- `getRooms` returns one row per rate. `room` is named only on the first rate of each room; the
  rows after it with the same `roomId` are other rates (breakfast, cancellation) for that room.
  `maxPeople` is missing on some properties. Sold-out dates answer `input` (no rates on the page).
- `getHotel` has no dates: it does not say whether the property is available.
- Plain HTTP to booking.com meets an AWS WAF challenge (HTTP 202), so every call starts in the
  browser. `getHotel` and `getRooms` take about 3 s; the first `searchHotels` call can meet the
  challenge there too and climb to a full page load (about 20 s, then about 8 s a call).

## Maintainer notes

### 2026-12-24, logged out: totals, sort, filters, reviews

- `searchHotels` now reads the page's Apollo state (the `results` array after `SearchResultsPagination`)
  instead of the cards' HTML. The field names are the same; `rating` and `reviews` are numbers now, not text.
  New: `hotelId`, numeric price, taxes, currency, price before discount, stars, coordinates.
- New params `currency` (`selected_currency`), `sort` (`order`) and `filters` (`nflt`), and `currency` on
  `getRooms`. For Porto, 10 to 13 March 2027, `sort=price` with `ht_id=204;review_score=80` returned hotels
  scored 8 or more, cheapest first, in EUR. Without a currency the site quotes the caller's own (CAD here).
- Compared for Lisbon on the same dates: card price CAD 409, struck price CAD 455 and "+CAD 91 taxes and
  fees" equal `priceAmount`, `priceBeforeDiscount` and `taxesExtra` in the page state.
- `getReviews` replays the property page's persisted `ReviewList` GraphQL query, a read, whose hash is
  volatile. `ufi` and the score the page also sends are not needed. Capture stops it as an unknown POST
  unless `match` names it. The five sort values are the ones the answer's own `sorters` list.
- `getReviews` sends the page's `x-booking-csrf-token` as a session value. The first call on a new install opens
  the property page once to get it; without it the server answers 403.
- Failed: `offset` in the results URL is ignored (the page state says offset 0), and later results come
  only from a long GraphQL request on "Load more". `/reviewlist.html` is gone (404).
- The page's total (`nbResultsTotal`) sits beside the list, not in it, so a list answer cannot carry it.

### Earlier

Learned 2026-10-31 with `api-anything capture` and `add`, logged out (never signed in), from the
pages booking.com serves: `/searchresults.html?ss=...` and `/hotel/<cc>/<slug>.html`, each with an
explicit `--html` recipe over the `data-testid` attributes and the server-rendered rooms table
(`#hprt-table`). `learnedLoggedIn` is set to `false` by hand: the learning profile only held the
guest cookies booking.com gives every visitor (`bkng_sso_session` matches the sign-in name
heuristic).

| op | args | returns | tier |
|---|---|---|---|
| `searchHotels` | `destination`, `checkin`, `checkout`, `adults` | about 25 stays: `name`, `country`, `hotel`, `location`, `distance`, `price`, `rating`, `reviews`, `room` | 2 once the challenge is cleared, else 3 |
| `getHotel` | `country`, `hotel` | `name`, `address`, `latlng`, `rating`, `reviews`, `subscores`, `facilities`, `description`, `checkIn`, `checkOut` | 2 |
| `getRooms` | `country`, `hotel`, `checkin`, `checkout`, `adults` | one row per rate: `roomId`, `room`, `maxPeople`, `price`, `taxes`, `conditions`, `left` | 2 |

Checked with inputs that were not examples: `searchHotels destination=Madrid` (2027-01-20 to 23,
3 adults) and `destination=Kyoto`; `getHotel` for `gb/the-savoy` and `pt/eurostars-museum`;
`getRooms` for `gb/the-savoy` (2027-02-14, 1 adult). `api-anything verify booking` passed 3 of 3
in the learning home (all tier 1) and 3 of 3 from an empty `API_ANYTHING_HOME` (`searchHotels` at
tier 3, the others at tier 1).

- By 2026-12-04 plain HTTP answered the AWS WAF challenge (HTTP 202) for all three reads, from a
  home connection and from the CI runner, so `minTier` is 2 for each. `verify booking` from an
  empty home then passed 3 of 3: `getHotel` and `getRooms` at tier 2, `searchHotels` at tier 3.
- The example dates (2027-10-13 to 15) were moved out by hand so `verify` keeps working for about
  a year; move them again before they pass.
- `address` strips the location-score blurb ("Excellent location – rated 9.7/10!") the page
  appends to the address text, by regex; `checkIn`/`checkOut` are read by regex from the policies
  section's text ("From 3:00 PM", "Until 11:00 AM").
- Sold-out dates were not tried live: with no `#hprt-table` rows the runtime replays the example,
  which answers, so the call should come back `input`.
- `maxPeople` reads the rooms table's screen-reader text; on `gb/the-savoy` that cell has none.
- `hotel` comes from the result link; a slug with a language suffix (`.en-gb.html`) would not be
  matched, but none appeared logged out with `accept-language: en-US`.
- The JSON-LD `Hotel` block on the property page has name, address and rating too; the HTML recipe
  was chosen for the facilities, subscores and policies it adds.
