No account is needed. Prices are in GBP.

- Start with `locations`: its `id` and `type` are `locationId` and `locationType` in `searchProperties`
  and `countProperties`. Streets are not covered. Similarly named places appear together, so check
  `displayName`.
- `searchProperties` returns 24 homes a page plus, on most pages, one `featured` home first, which is
  a paid placement, ignores `sort` and can repeat on other pages. Add 24 to `index` for the next page.
  Rightmove serves at most 42 pages; narrow the price range to see past that. `countProperties` gives
  the total for the same filters.
- For rentals set `channel` to `property-to-rent`: `price` is then per `priceFrequency` (usually
  monthly) and `minPrice`/`maxPrice` are monthly rents.
- `size` is empty when the agent gave none, and `bedrooms` is 0 for a studio and for land.
  `lastChange` is `new` or `price_reduced`, with its date in `lastChangeDate`. `priceQualifier` holds
  words such as "Guide Price" or "Offers in Region of". Prefix `path` with
  `https://www.rightmove.co.uk`.
- `getProperty` with an id that no longer exists answers `rate` although Rightmove is not limiting anything,
  and pauses every Rightmove call for three minutes. Take ids from a fresh search, and treat a listing that
  answers `rate` on its own as gone.
- For comparable sales use `soldPrices` with a postcode (`cb3-0sj`), an outcode (`cb3`) or a place
  (`cambridge`), newest sale first. Recorded sales run about two
  months behind (the newest on 2026-12-24 was 30 October). It shows each home's latest two sales;
  `previousSold` is missing when there is one.
- `soldPriceSummary`'s `summary` is Rightmove's own text for the whole place over the last year; the
  filters change only `homes`, the count of matching homes. A postcode can have no summary text.

## Maintainer notes

Verified 2026-12-24, logged out, over plain HTTP (tier 1), from a fresh home.

| Operations | Request |
| --- | --- |
| `searchProperties`, `countProperties` | `GET www.rightmove.co.uk/{channel}/find.html`, JSON in `__NEXT_DATA__` |
| `getProperty` | `GET www.rightmove.co.uk/properties/{id}`, HTML by `data-testid` |
| `soldPrices`, `soldPriceSummary` | `GET www.rightmove.co.uk/house-prices/{location}.html`, HTML |
| `locations` | `GET los.rightmove.co.uk/typeahead` |

- Each search filter was sent alone for Cambridge and changed the total and the rows as named: 1,027
  homes unfiltered, 129 at 400,000 to 450,000, 246 with exactly 3 beds, 1,547 within 3 miles, 37 added
  in 7 days, 494 freehold, 71 with 3 or more baths, 1,706 with sold subject to contract. `keywords`
  changed nothing and was left out.
- The sold page answers 307 to its not-found page for `soldIn=0`, an empty value, or `sortBy`, though
  its own menu offers 0 for all years. `soldIn=40` gives the same 33,789 homes as no filter. No
  sort param tried (`sort`, `sortType`, `orderBy`) changed the order.
- `getProperty`'s page keeps its data in an index-compressed array (`__PAGE_MODEL`), which no recipe
  can read, so the op reads the page by its test ids.
- A listing that does not exist answers 404 with a 290 KB page whose cookie text says "rate-limiting",
  which the classifier reads as `rate`. No check covers it for that reason.
- `locations` was learned on 2026-10-26 from homepage typeahead captures. Healing opens the homepage
  and fills the for-sale search box after five seconds.
