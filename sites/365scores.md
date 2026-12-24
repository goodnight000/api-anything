No account is needed.

- Sports by number: 1 football, 2 basketball, 3 tennis, 4 hockey, 5 handball, 6 American football, 7 baseball, 8 volleyball, 9 rugby.
- `gamesByDay` dates are DD/MM/YYYY, days of `timezone`. All competitions of a football day are over 200 games: keep `majorOnly` true or ask for fewer fields.
- A score of -1 means the game has not started. `status` is text such as Scheduled, Ended, Final or the period; `clock` is the live minute.
- To research a game: `search` a team, `teamFixtures` for its next games, then `headToHead`, `teamResults` for form and `standings`.
- `gameStats` has one row per stat and team; `teamId` says whose. Before the game it answers class `input`.
- In `getGame`, the last of `periods` is the total. Line-ups are named for football only as formations and `players`; `homeLineupStatus` NotConfirmed means a prediction.
- `recentForm` in `standings`: 1 won, 0 lost, 2 drawn, newest first. In the NBA `position` counts within the conference, `group` 2 (East) or 3 (West).
- Betting predictions on the site are left out.

## Maintainer notes

2026-12-24, signed out, over plain HTTP to webws.365scores.com, the site's own API. `appTypeId`, `langId` and `userCountryId` are fixed values the site sends too.

- Checked against FotMob for the same match (Arsenal 3-2 Manchester United: goals at 7 and 32 minutes, possession 49%, expected goals 1.19, 11 shots) and the Premier League table (Arsenal 37 points from 16, 28-14). The site's page in Chrome showed the same round 17 fixtures and times as `gamesByDay` for 26 December 2026.
- The form codes were read from Arsenal's row, which has one league defeat and four draws, and the NBA rows, which only hold 0 and 1.
- An unplayed game's statistics answer has no `statistics` key.
