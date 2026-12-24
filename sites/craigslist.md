No account is needed. Use `searchArea`: it takes any area and category. `search` is the older op, for-sale listings in the SF Bay
Area only.

- `area` is the Craigslist area name in its URL: `newyork`, `losangeles`, `chicago`, `seattle`. `category` is a code: `sss` all for
  sale, `cta` cars and trucks, `bia` bikes, `fua` furniture, `apa` apartments, `jjj` jobs.
- One answer holds up to about 350 listings and there are no pages. Narrow with `minPrice`, `maxPrice` or `titlesOnly`. The output is
  capped at 20,000 characters: check `truncated`.
- The words also match descriptions, so a title may not hold them. Set `titlesOnly=T` for a tight price comparison.
- A `$0` or `$1` price is a placeholder, and a job's price is not its pay. Leave them out of an average. `condition` keeps only ads whose
  seller filled it in, which is few.
- `getListing` takes `slug` and `reference` from the same result. `reference` is not the post number. A removed listing is `input`.
- Craigslist has no seller ratings. The description is left out because it can hold contact details, and `searchArea` leaves out
  the location because housing labels can hold a street address.

## Maintainer notes

On 2026-12-24, signed out: `searchArea` gained `sort`, `condition`, `titlesOnly`, `hasImage` and `postedToday`, both searches return `slug`
and `reference` for `getListing`, and `getListing` returns `posted` and `postId`. An empty value for any of these params is neutral (the site
redirects to the address without it; the same 255 results). An empty result is now `[]`: the check that expected `input` for
it expects `empty`. Each param was sent alone on `trek` in Denver bikes and changed the answer as it should. Dearest first matched the
rendered page: $8,500, $5,700, $5,650, $4,800, $4,699. `radius` with a postal code moves to another path (`/search/city/`) and was left out.
The site ignores `s=120`, so there is no paging to learn.

On 2026-11-01, logged out, an isolated home captured the real GET documents for New York cars and Seattle bikes with different queries and price bounds. `searchArea` was learned from both captures; the existing operations remain unchanged. Its default request was checked with `--dry` and leaves both price parameters absent. An unknown area returned tier-1 HTTP 404 classified as input. On Chicago furniture searches, the unfiltered, minimum-only and maximum-only calls returned different results; a held-out Chicago furniture search with both bounds matched the captured document's first title, price and URL. Los Angeles apartment and job searches returned title, price and URL. The category field is deliberately unrestricted: limiting an enum to the tested categories would prevent other Craigslist categories from being searched. Category coverage beyond these examples is not verified.

The first and subsequent calls from a fresh home containing only the exported spec used tier 1. The example and two public checks exercise bounded searches; an implausible query is checked as input because the site's empty page does not contain the results selector. Housing location is not exported by the new recipe. Captures used write interception, without posting or replying.

Verified signed out on 2026-10-26 UTC with an isolated api-anything home and no browser-session imports. Real frontend document captures `cmvp20czb` and `cmvp20dyk` learned `search(query)` from `bicycle` and `piano` with no warnings and minTier 1.

Source and request URL: `https://www.craigslist.org/search/area/sfbay?cat=sss&query={query}`. The old `https://sfbay.craigslist.org/search/sss?query={query}` responds with a 301 and must not be matched as the data response. An initial local operation matched that redirect and was replaced before export.

An unseen `query=violin` tier-1 call returned 102 of 207 listings under the output cap. A separate real frontend document capture had all 207 rows. All 102 returned listing URLs appeared in that capture and the first title, URL, price and location matched. Public listing references came from these results, never guessed IDs.

Tier-1-only verify passed the stored bicycle example and the piano and violin result checks. Export retained only public example/check values. A second initially empty home, given only the exported spec, reproduced the violin result at tier 1 without a Cookie request header or stored credentials. The response created one anonymous cookie afterward. No browser was used by the fresh-home call.

The recipe reads `ol.cl-static-search-results li.cl-static-search-result`, with title, link, price and location from each item. This covers the HTML fallback list rather than the dynamic interactive frontend. No completeness or strict title-substring guarantee is claimed. Worker evidence is in ignored `bench/explore/state/discovery/maps-jobs-r3/home/`.

On 2026-10-27 UTC, getListing was learned with the existing CLI from two genuine exact-GET frontend document captures, using actual links from the retained bicycle search. The Specialized and Bianchi examples differ in title, price, attributes and image availability. The unchanged capture-document helper intercepted all other requests under an isolated profile and the owned global browser mutex. Captured request headers were preserved. The existing search operation, its three cases and all site metadata were retained.

Qualification uses an operation-specific core-classification fetch guard with a localhost stop proof, stored-template tier 1 calls, a held-out BMX listing, and a separate initially empty home containing only the final public export. The first cold details call has no Cookie or Authorization at both fetch and transport boundaries. Later site-issued guest cookies, if present, are recorded by name in private evidence. All read cases are checked at final operation hashes. Exact results, limits and hashes are in docs/research/discovery/craigslist-depth-qualified-r1.md and its ignored receipt directory. Parent integration checks remain separate.
