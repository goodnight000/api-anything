Copy `productSlug` from the final segment of an ALDI UK `/product/` link, including its full suffix. Coverage was checked on three AMBIANO appliance pages. Other categories and arbitrary slugs are unqualified.

Details are retailer descriptions and advertised specifications, which may change. The bullet list is the page's Product Details list, not a complete technical specification or an independent assessment of safety or performance. Descriptive text may join adjacent paragraphs or bullets without separators.

`selectedOptionLabel` is the retailer's initial option label for that exact URL. It may be absent and does not enumerate every option or establish a universal colour/material taxonomy. For example, `Stainless Steel` and `High Speed Blending Set, Black` are preserved literally. Numeric URL suffixes have no assumed model, GTIN or variant meaning. No stock, availability, current price, power, dimensions or manufacturer model is inferred.

## Maintainer notes

Qualified signed out on 2026-10-26 using exact-document SSR frontend captures with other requests aborted, then tier-1 replay. This does not establish fully hydrated GUI behavior. Source listing: https://www.aldi.co.uk/products/specialbuys/electricals/k/1588161416584101 . The official mobile-app and supplier-intake screen established consumer overlap but no readily usable anonymous technical catalogue API contract.

Full capture IDs, checked inputs, body and artifact hashes, resource receipts, independent comparison and qualification limits are in `docs/research/discovery/aldi-qualified-r1.md`. No account cookies were imported.

The Soup Maker example and the Immersion Blender check answered HTTP 410 by 2026-11-26 (Specialbuys leave the site). They were replaced with two core-range AMBIANO products from the electricals listing, `ambiano-dual-zone-air-fryer-000000000000750527` and `ambiano-warming-plate-000000000000753503`, which answered `applianceDetails` at tier 1. The request and recipe are unchanged.

The air fryer example answered HTTP 410 by 2026-12-22. It was replaced with `ambiano-dehumidifier-000000000000765694`, found through the site's own search on 2026-12-23.

The kettle and milk frother check answered HTTP 410 by 2026-12-30. It was replaced with `ambiano-6-cup-rice-cooker-000000000769534001`, found through the site's own search on 2027-01-02. That page also gives a `selectedOptionLabel`, which the example's does not.
