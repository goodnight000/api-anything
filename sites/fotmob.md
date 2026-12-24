No account is needed. Football (soccer) only. Times are UTC.

- To research a match: `search` a team, `teamMatches` (or `leagueMatches`) with `from` and `to` for its id, then `getMatch`, `matchLineups` (predicted before the teams are out, with who is injured), `headToHead` and `getTeam` for form. After it: `matchEvents`, `matchStats`, `homePlayers` and `awayPlayers` for ratings.
- `search` options have the id in `payload.id` and after the `|` in `text`. A fixture coming soon shows in `matches`.
- Table rows: `idx` is the rank, `scoresStr` goals for and against, `pts` points.
- `score` is home - away, and absent before a match. Form lists run from the oldest to the newest; in `getMatch` they are the five matches before that one.
- `homeWinsDrawsAwayWins` counts past meetings from the side of that match's home team.
- `seasonRatings` and the like are FotMob's ratings, out of 10. A player with few minutes has none.
- `valueEur` is an estimated transfer value, not a price.
- Whole-season lists are long: give `from` and `to`.

## Maintainer notes

2026-12-24, signed out, over plain HTTP. The data is the `__NEXT_DATA__` JSON in the pages FotMob serves to everyone; `/match/<id>` and id-only team, player and competition addresses work without the slug. `search` is the search box's own request (apigw.fotmob.com).

- FotMob's JSON API (`/api/data/...`) answers 403 `TURNSTILE_SILENT` without a token from Cloudflare Turnstile, so nothing here uses it. In Chrome a "Confirm you're human" box lay over the match page; it was not touched, and the page's text could be read under it.
- Compared there: Arsenal 3-2 Manchester United (scorers and minutes, stadium, round) and Arsenal's form 1-1, 1-1, 2-4, 4-1, 3-2 with Crystal Palace next. The 38 past meetings listed by `headToHead` add up to the tally 14, 9, 15.
- Lists taken with `[*]` leave out items that lack the field, so events, line-up ratings and seasons are ops of their own instead of parallel lists.
- `from` and `to` cut the season's list after it is read (`response.range`); it needs both, hence the wide defaults.
