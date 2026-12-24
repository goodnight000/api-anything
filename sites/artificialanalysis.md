No account is needed.

- `getLeaderboard` is sorted, best first: use it to shortlist. `listModels` has the prices and measured speed of
  every model, unsorted; ask for the fields you need, since the list is long.
- A model appears once per effort level (`Max`, `High`, `Low`), with very different cost and speed. The slug in
  `model` is shared by them.
- `intelligence` is the site's own index and null for models it has not scored on the current version. Token
  prices are USD per million tokens. `costPerTask` is USD to run one index task, which includes reasoning tokens
  and so compares real cost better than token prices.
- `secondsToFirstAnswer` includes thinking time.
- `elo` in the image, video and speech leaderboards comes from blind votes. Overlapping `eloInterval`s mean no
  clear winner.
- `getModelFacts` returns the page's own questions and answers as text.

## Maintainer notes

Verified 2026-12-24, logged out, all at tier 1.

- `listModels`, `listProviderOffers` and `listModelProviders` ask for the page with the header `RSC: 1`, as the
  site's frontend does on in-app navigation, and read the JSON list in that answer. The others read page HTML.
- Compared: the top of the leaderboard with the page's table (Claude Opus 5.6 65, $11.54, 26.4 minutes) and
  `kimi-k3-1-pro` with its page.
- The provider list names each provider's own price, which can differ from the page's headline price (the
  creator's API).
- The site changes its benchmarks often. If a list name in the RSC answer changes (`initialModels`,
  `initialRows`, `hostModels`), those three operations drift.
