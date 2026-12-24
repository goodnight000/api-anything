No account is needed. Every call runs in the browser, about 1 to 2 seconds each after the first.

- To research a match: `search` a team, `teamFixtures` or `leagueDay` for the match `id` and `customId`, then `matchForm`, `headToHead` (takes `customId`), `matchLineups`, `homeLineup`, `awayLineup`, `homeMissing` and `awayMissing`. After it: `matchStatistics`, `matchIncidents`, and the line-ups for ratings.
- In `search`, `type` says what an `id` is for: team, player, uniqueTournament (a `leagueId`), event, referee. A tennis player is a team there.
- `startsAt` and `contractEnds` are Unix seconds.
- `homeScore` leaves penalties out; they are in `homePenalties`. Before a match there is no score.
- `teamMatches` is oldest first within a page, so the latest match is the last row of page 0. `headToHead` is newest first and starts with a coming match, when there is one.
- `standings` needs a `seasonId`: from `listSeasons`, or any match of that season.
- `playerSeasons` and the line-up figures are for football. Ratings are Sofascore's, out of 10.
- `value` is an estimated transfer value.

## Maintainer notes

2026-12-24, signed out. www.sofascore.com answers plain HTTP with 403 (Varnish) on the home page and the API paths tried, with and without a browser user agent. Its pages open normally in Chrome with no challenge, and their own requests to `/api/v1` are answered, so every op is tier 2 (a fetch from the site's page).

Compared in Chrome with the page of Arsenal 3-2 Manchester United: goals, cards and substitutions with their minutes, the stadium, and Bruno Fernandes's 9.2. The table and possession (49%), expected goals (1.19 and 2.84) agree with FotMob. Held out: Real Madrid, the NBA on 20 December 2026, Alcaraz.

- `/sport/football/scheduled-events/<date>` is gone (404). The site now loads a day one competition at a time, hence `leagueDay`; `365scores` has a whole day in one call.
- The missing players are ops of their own because a player without a listed reason would shift parallel lists.
- Betting odds were left out.
