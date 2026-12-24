No account is needed to search and read. Some downloads ask for the user's own Civitai account.

- **Licence settings:** `creditNotRequired` false means credit the creator (model name, creator, link).
  `commercialUse` lists what is allowed: `Image` (sell generated images), `RentCivit` (use in Civitai's own paid generator), `Rent` (use in
  other paid services), `Sell` and `SellMerge` (sell the model or merges). Empty means no commercial use. The base model's own
  licence applies too, and is not in the answer.
- `mature` marks a model whose author flagged it. Most are filtered out, not all, so check it. `listImages` returns only
  images rated safe.
- `searchModels` returns one kind at a time, LORA unless `type` says otherwise.
- For the next page pass `nextPage` as `cursor` with the same other args.

## Maintainer notes

2026-12-24, signed out, tier 1, from Civitai's public REST API (`/api/v1`). The website itself answers plain HTTP
with a Cloudflare challenge; the API does not.

Held out: model 105784. Name, creator and 9,331 downloads match its page opened in a browser. The licence settings were
compared only in the page's embedded data, not as visible text. Failed: `images?modelId=` ignores `sort` and
`period`, so `listImages` takes a version id; `query` with `period` returned nothing, so search has no `period`.
