Copy the eight digits after `A-` in a Target US product link. The title can name the selected variant while the page summary describes the product line. An unavailable TCIN can return `input` with HTTP 404.

## Maintainer notes

Learned and verified signed out from a home connection on 2026-12-09. `api-anything verify target` passed all three cases at tier 1. The direct GET of `/p/-/A-{tcin}` reads the product heading, canonical link, and summary from the HTML.

The learning captures used TCINs `13051854` and `94981746`. The tier-1 call for held-out `95292928` matched all three fields in a separate browser capture. TCIN `00000000` showed “Item not available” with HTTP 404.

The earlier cloud run got a PerimeterX challenge (HTTP 435) on search. Its product-detail read worked at tier 1. From the home connection, the search document returned HTTP 200 with a results shell, and its product-results request still returned HTTP 435.
