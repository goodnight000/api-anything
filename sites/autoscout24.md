No account is needed. Prices are in euros and cover Germany, Austria, Belgium, Spain, France, Italy,
Luxembourg and the Netherlands.

- `make` and `model` are the words in the site's addresses, such as `mercedes-benz` and `c-220`.
  `listModels` gives a make's most listed ones, not every one. A model the site does not know is not refused: it
  answers the whole make, so check `model` in the rows or `title` in `countCars`.
- `searchCars` returns 20 cars a page and at most 200 pages. `countCars` gives the total for the same
  filters; narrow by price or year when it is over 4,000.
- To watch a market, sort by `age` with `descending` 1 for the newest listings. The standard order puts paid
  placements first.
- `priceRating` is the site's own comparison with like cars: `top-price`, `good-price`, `fair-price`,
  `somewhat-expensive`, or `toolow-price` (suspiciously cheap); `unknown` when it made none. Sold prices are
  not published.
- `firstRegistration` is MM-YYYY in a search and a date in `getCar`; it is `unknown` or missing for new cars.
  `netPrice` is the price without VAT, when the VAT can be claimed back. `mileageKm` is text in a search.
- `url` in a search is a path: prefix it with `https://www.autoscout24.com`. Descriptions are in the seller's language.
- A sold or withdrawn car answers `input`.

## Maintainer notes

Verified 2026-12-24, logged out, over plain HTTP (tier 1), from a fresh home. Every op reads
`__NEXT_DATA__` of a page: `GET www.autoscout24.com/lst/{make}/{model}`, `/lst/{make}` and `/offers/{id}`,
which redirects to the listing's full address. The site moves some filters into the path by redirect
(`fuel=D` to `/ft_diesel`); empty ones are dropped.

- Each filter was sent alone for the BMW 320 (11,659 cars) and its rows checked: price 10,000 to 12,000
  (613), 50,000 to 60,000 km (385), registered 2015 to 2016 (611), diesel (6,090), automatic (8,572),
  Germany (4,847), new (379), sorting by price and by age, and page 2.
- `condition` takes only U and N: the site's own codes for demonstration, employee, classic and
  pre-registered cars sent there changed nothing, so they are left out.
- A held-out Golf search was compared with the rendered page: the headline total and the title, price and
  mileage of the rows agreed.
- Phone numbers, contact names and street addresses are in the page's data and are not picked.
