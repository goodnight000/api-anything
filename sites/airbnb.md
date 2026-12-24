No account is needed.

- `search` needs a place (`loc`, in any script: `São Paulo`, `東京`; add the country when the name is
  common) and dates as YYYY-MM-DD. It answers 18 stays a page; `cursor` takes the listed values in
  order for pages 2 to 5. `price` is the total for the whole stay with fees and taxes, in `currency`,
  and `maxPrice` caps it before local taxes, so a few totals come out slightly above. An empty list means nothing fits the filters.
- Chain: `listing` from `search` goes to `getQuote`, `getCalendar`, `getReviews` and `getPolicies`. It is
  the base64 of the room number in `https://www.airbnb.com/rooms/<number>`: decode it for `getListing`,
  or encode a room number to get it.
- `getQuote` pairs `lines` with `amounts` in order. When `available` is false, `unavailable` says why
  and there is no price. `instant` true means the host need not approve the stay.
- `getReviews` answers 24 at a time. Texts are in the guest's own language.
- `getListing` reads the room's page and fails where Airbnb sends visitors to a country domain
  (seen from Canada: airbnb.ca). The other operations are not affected.
- Listing descriptions can be cut short, coordinates are approximate and ratings can be missing.

## Maintainer notes

### 2026-12-24, logged out: quotes, calendar, reviews, policies

All tier 1. Seen in the listing page's own requests and replayed with only the public `x-airbnb-api-key`.

- The type prefixes `StayListing:` and `DemandStayListing:` are 12 and 18 bytes, both multiples of three, so
  the base64 after either prefix is the same text. `search` returns that text as `listing` and each operation
  puts its own prefix before it. That avoids a parameterized `b64` layer, which shared specs refuse, and
  makes reviews possible; `StaysPdpReviewsQuery` rejects the `DemandStayListing` id search returns.
- Held out: Porto, 10 to 13 March 2027, two adults. Room 38350016 was $266 total in `search` and in
  `getQuote` (3 nights x $82.18, taxes $19.21, total $265.76). Room 16647087 was $275 in both.
- `maxPrice` with `price_filter_num_nights=1` caps the stay's total: Seville, 3 nights, 150 EUR gave the one
  two-bedroom stay at 141 EUR total. Without that raw param the same number is read per night.
- Page cursors are the base64 of `{"section_offset":0,"items_offset":18,"version":1}` and its multiples. The
  answer lists cursors for all pages but no next one, so `paging` cannot be declared.
- The four listing operations' trigger is one fixed room page, since `listing` is not in its address. Their
  hashes are volatile. A field named `key` was masked as a credential by an agent's output viewer.
- `getListing` failed on this date from a Canadian address: `www.airbnb.com/rooms/<id>` answers a form that posts to
  `www.airbnb.ca/v2/domain_switch/handoff`. The page there still has the same JSON-LD, but it is another
  registrable domain, which neither tier 1 nor a capture's match follows. The spec is unchanged.
- With `maxPrice=500`, totals ran from 330 to 531 EUR: the site applies the cap before local taxes.
- The dates searched for were the ones priced: `listingParamOverrides` named no other dates.

### Earlier

Verified 2026-11-01, logged out, using an isolated `API_ANYTHING_HOME`. Both operations and their
public result checks passed at tier 1. Search examples were Lisbon and Barcelona with different
dates and guest counts. The held-out Porto search for 2027-07-10 through 2027-07-14 with four
adults matched the captured page request's listing names and prices, with minor ranking changes.
Changing check-in, check-out and adult count separately changed prices or results. Listing examples
were rooms 31315228 and 34566309; the held-out 19615050 response matched its page's structured data.

| op | args | returns | tier |
|---|---|---|---|
| `search` | `loc`, `checkin`, `checkout`, `adults` | first page of stays, total price labels and ratings | 1 |
| `getListing` | numeric room `id` | public structured listing details and photos | 1 |

`search` replays the read-only `StaysSearch` GraphQL POST, learned with a soft navigation from
the homepage. The public `x-airbnb-api-key` is shared by the frontend. The persisted-query hash
in the URL and body is volatile, and `match` names only the operation and wildcarded path, so a
deploy that rotates it heals by rescan (verified live on 2026-09-27: about 5 s). Each param
fills two JSON leaves, one in `staysSearchRequest` and one in `staysMapSearchRequestV2`.
`x-csrf-token`, `x-csrf-without-token`, `x-client-version` and two `treatmentFlags` entries are
`session:` refs; with no session they are left out and the search still answers.
`getListing` reads the `VacationRental` JSON-LD from the room document. Its occupancy value
disagreed with the listing API's guest capacity on a sampled room, so it is intentionally omitted.

No empty-result check was established, and no
write or reservation was attempted. No challenge or blocking was observed.

### Reviews, 2026-11-01, logged out

An experimental `getReviews` replayed the read-only `StaysPdpReviewsQuery` GET using a slot
that base64-encodes `StayListing:<numeric room id>`. Captures used rooms 31315228 and 34566309;
the held-out room 19615050 returned the same 24 ratings and dates as the request captured from
its live page. It passed verification and an empty-home call at tier 1, but is not bundled:
shared-spec vetting rejects a parameterized `b64` layer, including one nested in a GET query.
The returned reviews use Airbnb's relevance order, not strictly newest first.

The calendar request encodes `DemandStayListing:<numeric room id>` but also fixes its start month
and year in the request, so replaying a captured template would eventually return stale months.
The observed booking-panel query returned an unavailable result for the sampled dates rather than
an itemized quote. Neither operation was bundled without a reliable, validated result. No
challenge or blocking was observed during these captures.
