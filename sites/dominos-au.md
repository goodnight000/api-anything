No account is needed for `findStores`. `findDeliveryStore` and `getMenu` were learned
logged in, so a signed-out verification run skips them.

- `findStores` takes `lon` and `lat` as strings in signed decimal degrees (for example
  `151.205043` and `-33.874740`): longitude first, latitude second, southern latitudes
  negative. It returns nearby pickup stores; a store's `storeNo` is the number `getMenu`
  takes.
- `findDeliveryStore` takes a delivery address split into `streetNo`, `street` (the street
  name, without the number), `suburb` and a four-digit `postCode`, all as strings. Whether
  an address can be delivered to is whatever this operation answers for it: there is no
  separate delivery-area list, and a nearby pickup store does not imply delivery.
- `getMenu` takes a numeric `storeNo` and a `serviceMethod` of `Pickup` or `Delivery`.
  Prices and availability vary by store and by service method, so a price is only the
  price for the store and method asked about.

## Maintainer notes

Sources for the examples, all public and none of them a personal address:

- `findStores`: the example coordinates are Sydney Town Hall; the check coordinates are
  the Bureau of Meteorology's Melbourne regional office area.
- `findDeliveryStore` and `getMenu`: the street addresses and store numbers are from
  Domino's own public store pages,
  https://www.dominos.com.au/store/nsw-sydney-cbd-98661 (Sydney CBD, store 98661) and
  https://www.dominos.com.au/store/vic-elizabeth-st-98762 (Elizabeth Street, Melbourne,
  store 98762).

Verification record:

- 2026-12-04, Windows, signed-out (guest) session, with the network egress checked as
  Singapore: `verify dominos-au` ran `findStores` only — both the example and the check
  passed — and skipped `findDeliveryStore` and `getMenu`, which were learned logged in.
  Logged-in verification of those two operations is still pending: no result yet.
- Re-run the same day from an isolated home on a Linux VM (also a Singapore egress,
  signed out): the same result — both `findStores` cases passed at tier 1, and the other
  two operations were skipped as needing a login.
- A logged-in run was attempted the same day: there is no existing account, and
  creating one stops at a step that requires a phone number, which was not available.
  Logged-in verification of `findDeliveryStore` and `getMenu` therefore remains
  pending, with no result claimed for either operation.
- An Australian IP may matter for these results; the run above was not from one.
