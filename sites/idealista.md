No account is needed. Spain only; prices are in euros. Every call opens a real browser page and takes 3 to
10 seconds, spaced two seconds apart, so ask for what you need rather than sweeping.

- `location` is the town and province in the site's address: `madrid-madrid`, `barcelona-barcelona`,
  `valencia-valencia`, or a whole province such as `malaga-provincia`. For one district, take `city`
  and `district` from `listDistricts` and use `searchDistrict`.
- A search with no matching home, or a place the site does not know, answers `input` (the site sends a
  404 for both). Past the last page the site answers page 1 again: stop after
  `countHomes`' `total` divided by 30, rounded up, or when the ids repeat.
- `price` and `pricePerM2` are text, such as `370,000€` or `650€/month`. `priceBeforeCut` and `cut` appear
  only on a home whose price was lowered; `sort` `rebajas-desc` lists those first.
- `features` holds bedrooms, built area and floor in that order, but starts with parking when the listing has
  it, and leaves out bedrooms for a studio.
- Prices are asking prices. Sale prices are not published. To compare, use `pricePerM2` against
  `priceHistory` or `cityPrices`, idealista's own monthly averages of asking prices, whose numbers and months
  are in Spanish (`6.426 €/m2` is 6,426). They take other slugs than a search: `madrid-comunidad`,
  `madrid-provincia`, `madrid`; or `cataluna`, `barcelona-provincia`, `barcelona`.
- `getHome`'s `costs` holds community fees when given. Many descriptions are machine-translated.

## Maintainer notes

Verified 2026-12-24, logged out, on the browser tier (tier 2), from a fresh home and a fresh browser profile.
Plain HTTP gets Cloudflare's 403; ordinary Chrome gets the page with no challenge shown. About 60 pages were
read that day, and none was refused. If a challenge appears, it is the site's to give: do not work around it.

| Operations | Page |
| --- | --- |
| `searchHomes`, `countHomes` | `/en/{operation}/{location}/con-precio-hasta_...,.../pagina-{n}.htm` |
| `searchDistrict`, `listDistricts` | `/en/{operation}/{city}/{district}/...`, `/en/{operation}/{location}/` |
| `getHome` | `/en/inmueble/{id}/` |
| `cityPrices`, `priceHistory` | `/sala-de-prensa/informes-precio-vivienda/{operation}/{region}/{province}/...` |

- Filters are words in the path. Every one is always sent, with a default that leaves nothing out: Madrid with all
  defaults counted 19,950 homes and the plain page 19,948 an hour before.
- Checked for Valencia, one filter at a time, on 30 rows: 250,000 to 300,000 euros, 80 to 100 m², three
  bedrooms, studios and one bedroom, each sort order but the biggest cuts, and page 2. The Madrid headline
  for 300,000 to 400,000 euros and two bedrooms read 1,030 in Chrome and 1,031 through the op.
- Phone numbers and advertisers' names are on the page and are not picked.
