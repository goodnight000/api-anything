No account is needed. This is Chess.com's own public data API.

- `username` goes in lower case. There is no search by name: use the username from a profile address (`chess.com/member/<username>`) or from `leaderboards`.
- Times are Unix seconds (`joined`, `endTime`, `...BestDate`).
- `listGames` takes one month, `year` and a two-digit `month`, and lists the oldest game first. An active player has hundreds: ask for fields such as endTime, white, whiteRating, whiteResult, black, blackRating, blackResult.
- Results: `win` for the winner; `checkmated`, `resigned`, `timeout` or `abandoned` for the loser; anything else (`agreed`, `repetition`, `stalemate`, `insufficient`, `timevsinsufficient`) is a draw.
- `timeControl` is seconds, with the increment after a plus sign (`180+2`); daily games read `1/86400`.
- A rating a player does not have is absent. `fide` is what the player entered.
- The answers are cached by Chess.com and can trail the site by up to a day.

## Maintainer notes

2026-12-24, signed out, over plain HTTP to api.chess.com/pub (the published-data API). It answered plain requests and gave a Cloudflare challenge to one that claimed to be Chrome, so the operations send no browser identity.

Compared in Chrome with chess.com/member/hikaru: rapid 2838, bullet 3412, daily 2239, joined 6 January 2014, and followers within a few. Blitz read 3404 from the API and 3413 on the page while he was playing. The API's own cache explains the difference.

- Each month's answer is large (2.5 MB for an active player) because it holds every game's moves; `pick` leaves them out.
- Without the `status` endpoint's presence data: whether a player is online is not returned.
