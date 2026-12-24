No account is needed. Calling a model does need one and is not covered.

- Prices are USD per token, as text: `"0.0000025"` is $2.50 per million tokens. `maxPrice` in `searchModels` is
  USD per million prompt tokens.
- A model id is `author/model`: `getModel` and `listModelProviders` take the two parts, both returned by the
  searches. Endings such as `:free` and `:batch` are separate offers with their own price.
- To choose a model: `listModelsForTask` or `getTopModels` for what others use, `searchModels` for price and
  context, then `listModelProviders` for the cheapest or steadiest provider.
- `latencyLast30m` and `throughputLast30m` are null when a provider had too little traffic.
- `created` is Unix seconds: when the model was added to OpenRouter.
- `listModelsForTask` keeps the site's own order, 20 models at most.
- Rankings measure tokens sent through OpenRouter, not quality. For quality and measured speed use the
  `artificialanalysis` site.

## Maintainer notes

Verified 2026-12-24, logged out, all at tier 1: the public API (`/api/v1`), the rankings page's tables and one of
its frontend requests.

- Compared: `mistralai/mistral-large-2512` with its page ($0.50 and $1.50 per million, 262,144 context) and the
  rankings with the page's visible tables.
- Every optional param was changed alone and changed the answer.
- An empty `sort`, `category` or `context` answers 400 and an empty `max_price` means free only, so those params
  have neutral defaults (`newest`, 1, 1000000) and the task list is its own operation.
- `max_price` leaves out the models priced as variable (479 of 489 remain with the default).
- `total_count` is in the response, but a list operation cannot return it beside its items.
