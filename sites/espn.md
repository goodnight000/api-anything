No account is needed.

- `date` is `YYYYMMDD`. ESPN groups games by US Eastern day, so a late game can start after
  midnight UTC (`date` in the result is UTC).
- `search` gives a player's `id` and `league`. For a team: `teamResults` for form, `teamSchedule`
  for what is next, `injuries` for who is out.
- `teamResults` and `teamSchedule` cover the NBA and NFL, this season only.
- `boxScore`: match each player's `stats` to the group's `lbls` by index. It needs a game that has
  started; an NFL one can pass the output cap.
- `playerGameLog`: `stats` line up with `columns`; `res` has the result, `opp` the opponent.
- `injuries` lists a whole league (the NFL has hundreds): use `fields` such as player,team,status.
- Soccer and other sports with a league segment in the URL are not covered.
- In `scoreboard`, `team1Home` says whether team1 is the home team (it usually is). MLB games have
  an empty `team1Score`/`team2Score`; get the score with `getGame`.
- College basketball scoreboards list only the games ESPN features by default (Top 25 and
  similar), not every Division I game.
- `standings` returns the current standings for NBA, NFL or MLB. Use each header's `i` as the
  index into a team's `stats` array; groups may contain divisions under `children`. The MLB
  result can be truncated, in which case use the returned result handle to retrieve the rest.
- `teamRoster` currently covers NBA teams only. Use ESPN URL abbreviations such as `lal`, `bos`
  or `gs`; a player's jersey or other field may be absent.
- `getGame` numbers are strings except `attendance`. `leaderStats`, `homeLeaders`,
  `homeLeaderValues`, `awayLeaders` and `awayLeaderValues` line up by index (`points`, `rebounds`,
  `assists` in the NBA; passing, rushing, receiving yards, sacks and tackles in football). Before a
  game, the score, linescores and attendance are missing and the leaders are season totals.

## Maintainer notes

Learned 2026-10-31 with `api-anything capture` and `add`, logged out, from the JSON ESPN embeds in
each page as `window['__espnfitt__']` (`--embedded`): `page.content.scoreboard.evts` on
`/<league>/scoreboard/_/date/<YYYYMMDD>` and `page.content.gamepackage` on
`/<league>/game/_/gameId/<id>`.

| op | args | returns | tier |
|---|---|---|---|
| `scoreboard` | `league`, `date` (example `nba`, `20261030`) | each game: `gameId`, `date`, `status`, `state`, `team1`/`team2` with abbrev and score, `team1Home`, `venue`, `note` | 1 |
| `getGame` | `league`, `gameId` (example `nba`, `401909277`) | `status`, home and away score, linescores and record, `venue`, `attendance`, leaders, `headline`, `recap` | 1 |

Checked with inputs that were not examples: `scoreboard` for `mlb` 20261024, `nfl` 20261101,
`college-football` 20261031, `wnba` 20260815, `mens-college-basketball` and
`womens-college-basketball` 20261103; `getGame` for a college football final, an NFL game not yet
played, an MLB World Series game and a WNBA final. `api-anything verify espn` passed 3 of 3 (2
examples and an offseason-day `empty` check) in the learning home and from an empty
`API_ANYTHING_HOME`, all at tier 1 (under 1.5 s).

- Learning tripped the live-credential guard on values that are page text, not credentials: the
  cookie `IR_gbd` (`espn.com`, in every URL), local-storage entries holding the page URL
  (`arLastUrl`, `visionPageUrl` and others) and one holding the browser's user agent
  (`ab.storage.device...`, which `add` turned into a `session:` ref for the `user-agent` header).
  They were removed from the four captures before `add --from/--from2`. A heal in a browser picks
  them up again and will be refused the same way.
- MLB scoreboard events carry runs in `competitors[].runs` and an empty `score`; picking `runs`
  would make every other league's call answer `drift` (the field is gone for the NBA example), so
  it is left out. The game page's `prsdTms.*.score` has MLB scores.
- The `league` enum lists the slugs checked with this URL shape. The standings page was initially
  left out because its stats are positional, with a column order that differs by league.

### 2026-11-01, logged out

Added `standings` from `page.content.standings.groups` and NBA `teamRoster` from
`page.content.roster.athletes`, using two page captures each. The standings headers retain
ESPN's per-league stat indices rather than assigning fixed columns. The held-out MLB standings
included Tampa Bay and the Yankees, and the held-out Warriors roster included Stephen Curry,
as on their respective pages. Both calls used tier 1; MLB standings exceeded the output cap.
The NBA and NFL roster payloads differ: NFL groups players by unit, so it is not included.

The team schedule page splits games into upcoming and completed lists. Its optional fields can
make separately flattened arrays lose alignment, so no schedule operation was added. News and
soccer were not investigated. The pages sent advertising and analytics requests during capture.
Anonymous page storage caused the browser user agent to be learned as a session reference;
the spec uses a generic user agent instead and was verified without login.

### 2026-12-24, logged out

Added `search`, `boxScore`, `teamResults`, `teamSchedule`, `injuries`, `getPlayer`, `playerStats` and
`playerGameLog`, all at tier 1. The pages embed `window['__espnfitt__']`; `search` and `injuries` use the
JSON hosts the site's own pages call (site.web.api.espn.com, site.api.espn.com).

- Compared in Chrome: Luka Doncic (36.0 points, 7.8 assists, 45.7 FG%, GTD with a quad contusion, 76ers
  next on 12/25) and the box score of game 401909277 (Moussa Diabate 31 minutes, 10 points, 5-11). Held-out
  calls: an NHL, a WNBA and a college football box score; Ohtani and McDavid for the player ops.
- The schedule ops read whole event objects and pick from each, so a missing field no longer shifts
  the others, the concern noted on 2026-11-01. They were empty or shaped otherwise for MLB, NHL
  and WNBA teams, so `league` is limited to nba and nfl.
- The injuries page keeps the team outside each player's row; the JSON names it in the row.
