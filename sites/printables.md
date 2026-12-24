No account is needed to search and read. Downloading files is done on the site.

- Model page: `printables.com/model/<id>-<slug>`. The `id` alone is enough for `getModel`.
- `searchModels` answers `{total, models}`; use `offset` for more. `topModels` is a list; pass `nextPage` as `cursor`.
- `makes` counts the prints people posted, the best sign that a model really prints. A `rating` of 0 with `ratingCount` 0 means nobody rated it.
- `categoryId` comes from `listCategories`. A parent id covers its children.
- `price` is null for a free model. Printables sells in US dollars. `premium` marks models for club members.
- Print hours, weight, materials and printer are what the designer filled in, and are often null. In `getModel`, `gcodes` are ready to print for the printer and material named.
- Designer names are public handles.

## Maintainer notes

2026-12-24, signed out, over plain HTTP to api.printables.com/graphql, the site's own API, which answers without a key or a challenge. www.printables.com itself answers with a Cloudflare challenge, to a fetch and in Chrome, so the page could not be opened and nothing was compared with it. Checked instead: the same model gives the same figures in `searchModels`, `topModels` and `getModel`, and each filter of `searchModels` changes `total` or the order (headphone stand: 1,218 in all, 381 with a make, 42 in 30 days, 3 featured).

- Introspection is off. Fields and sort values were found from the server's own error messages. `ordering` of `morePrints` is a string, and the server refuses values it does not know.
- About ten quick requests in a row were answered "Request was throttled", hence the pace.
- A trigger run cannot repair these ops while the site is challenged.
- The currency is from press coverage of the store's launch; the API has no currency field.
