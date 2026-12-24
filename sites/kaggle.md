No account is needed for these reads. Downloading files, notebooks and submitting need one and are not covered.

- `getDataset` and `listDatasetFiles` take `owner` and `dataset`, both returned by `searchDatasets`.
- `usability` runs from 0 to 1. Sizes are bytes.
- `reward` with `rewardType` is the prize: `USD` with an amount, or `KNOWLEDGE`, `SWAG` and similar.
- `deadline` is UTC. Getting-started competitions such as `titanic` have one far in the future.
- `getLeaderboard` returns the whole public leaderboard with team ids, not names. Follow `more` past the first
  few hundred rows. Final results can differ: they use the private score.
- `searchCompetitions` and `searchModels` page with `pageToken`: pass the previous `nextPage`.

## Maintainer notes

Verified 2026-12-24, logged out, all at tier 1. Datasets and models use `www.kaggle.com/api/v1`; competitions
use the site's own `www.kaggle.com/api/i/competitions.*` requests, which answered with no cookie or XSRF token.

- Compared with requests the pages sent in Chrome: the leaderboard of `playground-series-s6e12` (2,800 rows, same
  first two scores) and the dataset `camnugent/california-housing-prices`.
- Every optional param was changed alone and changed the answer.
- `/api/v1/competitions/list` and `/api/v1/kernels/list` answer 401 signed out.
- Team names are left out of the leaderboard on purpose: they are often people's names.
- `totalResults` is in the competition response, but a list operation cannot return it beside its items.
