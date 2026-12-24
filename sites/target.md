No account is needed. `tcin` is the digits after `A-` in a Target US product link. An unavailable one can return `input` with HTTP 404.

- Search and prices are not covered: Target serves both only from an address that challenges automated requests. Give the user the
  product link for the current price.
- `getProduct` names the selected variant. `getDetails` describes the product line, with ratings shared by all its variants, and
  `getVariants` lists each colour or size with its own `tcin`. A product with one version has no variants to list.
- `ratingCount` counts star ratings, `reviewCount` the written reviews that `getReviews` pages through, from page 0.
- `specs` lines carry the site's `<B>name:</B> value` markup.
## Maintainer notes

Learned and verified signed out from a home connection on 2026-12-09. `api-anything verify target` passed all three cases at tier 1. The direct GET of `/p/-/A-{tcin}` reads the product heading, canonical link, and summary from the HTML.

The learning captures used TCINs `13051854` and `94981746`. The tier-1 call for held-out `95292928` matched all three fields in a separate browser capture. TCIN `00000000` showed “Item not available” with HTTP 404.

The earlier cloud run got a PerimeterX challenge (HTTP 435) on search. Its product-detail read worked at tier 1. From the home connection, the search document returned HTTP 200 with a results shell, and its product-results request still returned HTTP 435.

### 2026-12-24, signed out, tier 1

`getDetails` and `getVariants` read the `product` object in the page's `__NEXT_DATA__`. `getReviews` calls
`r2d2.target.com/ggc/v2/summary`; its `key` is the web app's own, the same in every visitor's page, so it is kept literal
(`public`). `sortBy=most_helpful` answered the same list as `most_recent`, so it is not offered. Compared with the
rendered page: 13051854 (title, 4.76 out of 5, 220 ratings).

Still walled: `redsky.target.com` (`plp_search_v2`, `pdp_client_v1`, `product_summary_with_fulfillment_v1`) answered HTTP 435 with a
PerimeterX challenge, so search, price and stock were not added.
