No account is needed. This is AniList's own public GraphQL API.

- Scores are out of 100. `popularity` is how many users list the title.
- `idMal` is the MyAnimeList id of the same title.
- `formats` and `statuses` are JSON lists: `formats=["MOVIE"]`, `statuses=["RELEASING"]`.
- `startedAfter` and `startedBefore` are numbers, YYYYMMDD. All of 2016 is `startedAfter=20160000 startedBefore=20170000`.
- `airingAt`, `from` and `to` are Unix seconds in UTC. `nextEpisodeAt` is absent or null when nothing is scheduled.
- In `getMedia` and `airingSchedule`, `links` with type STREAMING are where to watch.
- `tags` with `isMediaSpoiler: true` give the plot away: leave them out unless asked.
- Adult titles are left out of `search` and `seasonChart`. `airingSchedule` marks them `adult`.
- AniList allows about 30 requests a minute, so calls are spaced 2 seconds apart.
- An empty page means the end of the list. AniList's own total is a rough figure and is not returned.

## Maintainer notes

2026-12-24, signed out, over plain HTTP to graphql.anilist.co. The queries are written by hand against the documented API, so `match.operationName` is ours, not the site's. A title's page on anilist.co stopped at "Verifying your browser..." in Chrome, so nothing was compared with it. `getMedia` 21519 was read for its facts, and `idMal` 52991 agrees with MyAnimeList's Frieren.

- A null variable is not the same as a missing one here: `format: null` or `season: null` keeps only titles without one, `format_in: null` is a server error, and `averageScore_greater: null` is refused. So `formats`, `statuses`, the dates and `minScore` have defaults that keep everything, and the season has an op of its own where it is required. `search`, `genre` and `tag` do accept null.
- `averageScore_greater: 0` drops titles with no score; -1 keeps them.
