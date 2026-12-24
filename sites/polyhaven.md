No account is needed. Everything on Poly Haven is CC0: free for commercial use, with no credit required.
`getAsset` returns the licence link, the notice, and `creditText` for a voluntary credit such as
"Wooden Table 02 by Serhii Khromov, Poly Haven (CC0)".

- There is no text search. Get category names from `listCategories`, then pass one or more to `listAssets`;
  an asset must be in all of them. Tags are returned but cannot be filtered on.
- `listAssets` answers an object keyed by asset id: the key is the `assetId` of the other ops. It is the whole
  list, not a page, so a broad category is cut to the output limit. Add a category to narrow it.
- `type` in an answer is 0 for an HDRI, 1 for a texture, 2 for a model. Dates there are Unix seconds.
- `getFiles` and `getTextureMaps` are keyed by format or map, then resolution (`1k` to `16k`), then file type.
  `include` lists the textures a gltf, blend or usd file needs beside it.

## Maintainer notes

2026-12-24, signed out, tier 1. `getAsset` reads the page's schema.org JSON-LD; the rest is the site's keyless
public API, api.polyhaven.com.

Held out: `wooden_table_02`. Name, author and CC0 match its page; the download count (65126) is drawn by script
and was not compared. `categories` and `within` both change the answer; an unknown category answers `{}`.
