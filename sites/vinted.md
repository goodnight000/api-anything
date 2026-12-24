No account is needed. This is the US site (vinted.com), prices in US dollars. Other countries' Vinted sites are not covered.

- `price` is what the seller asks and `totalPrice` adds Vinted's buyer fee: compare `totalPrice` with other marketplaces. Postage is extra.
- `slug` from a result goes to `getItem`. `getItemMetadata` is the older read of the same page: page title and summary only.
- `condition` as an arg is a number (6 new with tags, 1 new without tags, 2 very good, 3 good, 4 satisfactory). In the results it is the
  text. In `getItem` it is only `NewCondition` or `UsedCondition`.
- `brand` and `size` are missing when the seller left them out. The words match loosely: check `brand` and `title`.
- The seller's rating is on the item's page but not in these answers. Open `url` to see it.
- **An `auth` answer ("login page instead of content") here means nothing was found**, not that a login is needed: a search with no results, or
  in `getItem` an item that was sold. Do not ask the user to log in. `getItemMetadata` still reads a sold item's title.
- The site may ask for a browser after many calls. The tool then uses its own, which takes about 10 seconds.

## Maintainer notes

On 2026-12-24, signed out: added `search` and `getItem`.

- `search` reads the server-rendered grid (96 cards). Title, brand, condition and size come from the card's label ("NAME, brand: LEGO,
  condition: Very good, size: One size, 5.00 $, 5.95 $"). Empty prices and conditions are neutral: the same first cards as the bare search.
- `getItem` reads the page's schema.org Product. The visible item block is streamed into `<div hidden>`, which recipes skip. The seller's
  `feedback_reputation` and `feedback_count` are only in escaped script text, so there is no seller op.
- No results: the page shows `search-empty-state`, which the recipe names as `empty`, but the engine tests for a sign-in page first and Vinted's
  script text matches, so the call says `auth`. There is no `empty` check for that reason; add one once the engine reads `empty` first.
- A sold item's page has no Product metadata. When the `getItem` example sells, replace it with a slug from `search`.
- Each `search` param was sent alone on `levis 501` and changed the answer as it should. `getItem` was compared with the page of the same
  item: title, $20.00, Very good (Used), black, description.
- Cloudflare refuses some plain requests (403, "challenge"), more often after many calls. Tier 2 answered each time.

Verified signed out on 2026-10-26 UTC. Two genuine exact-document frontend captures were learned offline. Only the requested GET document was allowed; other requests were aborted. This does not establish a fully hydrated GUI. Canonical item links came from the actual responses to exact homepage item anchors, whose original queries were preserved privately. No tracking values are stored here.

Source pages and request URLs: https://www.vinted.com/ and https://www.vinted.com/items/{slug}. Capture IDs, exact checked inputs, heldout comparisons, public export, fresh-home first-request headers, current verification hashes, and provenance receipts are recorded in docs/research/discovery/vinted-qualified-r4.md. No private browser session was imported.
