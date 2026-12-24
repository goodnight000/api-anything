No account is needed. Prices are in Canadian dollars, distances in kilometres.

- `make` and `model` are the words in the site's addresses, such as `honda` and `cr-v`. `listModels` gives
  a make's most listed ones. A model the site does not know is not refused: it answers the whole make, so
  check `model` in the rows or `title` in `countCars`.
- `searchCars` returns 20 cars a page and at most 200 pages, in the site's own order, which puts paid
  placements first; it cannot be sorted. `countCars` gives the total for the same filters. To see the
  cheapest cars, lower `maxPrice` until the total is small.
- `priceRating` is the site's own comparison with like cars, with `top-price` the
  best; `unknown` when it made none. `getCar` gives the numbers behind it: `marketMedian` is the
  median price of like cars, and `marketRanges` the price band of each rating, cheapest first. Sold prices are not
  published.
- `priceConditional` true means the price has a condition, often financing with the dealer: read
  `description` for the cash price. Taxes and fees are extra.
- `mileageKm` is text in a search. A sold or withdrawn car answers `input`.

## Maintainer notes

Verified 2026-12-24, logged out, over plain HTTP (tier 1), from a fresh home. AutoTrader.ca runs on
AutoScout24's platform, so the requests match that spec's: every op reads `__NEXT_DATA__` of
`GET www.autotrader.ca/cars/{make}/{model}`, `/cars/{make}` or `/offers/{id}`. The site moves some
filters into the path by redirect (`region=ON` to `/reg_on`).

- Each filter was sent alone for the Honda Civic (7,072 cars) and its rows checked: price 10,000 to 12,000
  (250), 50,000 to 60,000 km (273), model year 2015 to 2016 (384), hybrid (1,606), manual (775), Ontario
  (3,585), new (2,318), used (4,754), hatchback (549), and page 2.
- Left out because the site ignored them: `sort` and `desc` (any key gave the same rows), `ustate`, and a
  postal code with a radius. The first-registration filter works but few Canadian listings carry one, so
  years use `modelyearfrom` and `modelyearto`.
- A held-out RAV4 search was compared with the rendered page: the headline total and the title, price and
  mileage of the rows agreed.
- The first of these requests timed out on connecting once; every later one answered.
- Phone numbers, contact names, street addresses and the VIN are in the page's data and are not picked.
