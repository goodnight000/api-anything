Signed-out reads of US federal campgrounds, permits and tours.

- Chain: `searchCampgrounds` (place and dates) gives `campgroundId`; `listCampsites` gives `campsiteId`; `getCampsiteNights` shows that site night by night.
- `searchCampgrounds` returns only campgrounds with at least one site free for the whole stay (`freeSites`). `checkout` is the day of leaving. An empty list means nothing is free near there: widen `radius` or move the dates. Prices are USD a night before fees; group sites cost more, which `priceMax` often shows.
- Nights far ahead are often not on sale yet (`NYR`). `getBookingWindow` says up to which date nights are on sale and when the next ones open.
- In `getCampsiteNights`, `Open` is free, `Reserved` taken, `Not Reservable` first come or closed. `nights` is keyed by date.
- In `listCampsites`, `details` and `values` pair up in order (Max Num of People, Pets Allowed, Max Vehicle Length).
- `getScores` rates phone coverage from 0 (none) to 4 (excellent); `carriers` and `coverage` pair up.
- Booking, lotteries and accounts are not covered.

## Maintainer notes

### 2026-12-24, signed out

All eight operations are the site's own JSON requests, at tier 1 without a cookie or key. They were read from captures of the campground page 232447 (Upper Pines, Yosemite) and the dated search page.

- Compared for Yosemite, 10 to 12 April 2027: the first campgrounds, their free-site counts and nightly prices matched the rendered search page. Held out: Lake Tahoe, 7 to 9 June 2027, and Nevada Beach (232768): score 4.5 from 438 matched its page.
- `radius` and `distance` are kilometres: the page shows 17 miles where the answer says 27.67, and its own search sends 165.
- `/api/search/campsites` ignores its date params, so it lists sites without dates.
- Not made: one call for every site of a campground by month. `/api/camps/availability/campground/<id>/month` answers it (about 500 KB), but as an object keyed by site id, and a recipe can only map a list.
- `/api/camps/campgrounds/<id>/rates` has the same keyed shape. Reviews' texts were not found signed out.
