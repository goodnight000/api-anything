Search covers the first page on Amazon.ca. Sponsored placements can appear among the products. Prices are displayed in Canadian dollars and can be absent. Amazon can broaden a query and return close matches.

## Maintainer notes

Learned and verified signed out from a home connection on 2026-12-09. The earlier cloud search returned HTTP 503. `api-anything verify amazon-ca` passed all three cases at tier 1.

The GET of `/s?k={k}` reads server-rendered product cards. Learning used `kettle` and `desk lamp`. For held-out `french press`, the tier-1 call and browser capture agreed on the title and price for all 48 shared ASINs. The call included 60 rows. The empty check uses a query for which the page explicitly reported no results.
