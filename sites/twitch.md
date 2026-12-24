No account is needed. Numbers are live and change by the minute.

- `login` is the name in twitch.tv/<login>; `channel` is how it is displayed.
- Category ops take the exact `name` (`Just Chatting`, `Counter-Strike`). Several games can share a name: `getCategory` answers the one people stream.
- `getChannel`: `live` is null when the channel is offline, and `lastBroadcast` says when it was last on. `schedule` is null when the channel keeps none.
- Watch a video at `twitch.tv/videos/<id>`. `kind` is ARCHIVE for past broadcasts, which Twitch deletes after some weeks.
- Lists are the first `first` rows, 100 at most. Twitch gives signed-out callers no second page.
- A channel or category that does not exist answers no data.
- Titles, tags and descriptions are written by streamers.

## Maintainer notes

2026-12-24, signed out, over plain HTTP to gql.twitch.tv. `client-id` is the web player's own, the same for every visitor and in the site's JavaScript; it is listed as public. The queries are written by hand, so `match.operationName` is ours, not the site's.

Compared with the pages in Chrome: Chess (4.1K viewers and 2.7M followers on the page, 4,272 and 2,691,038 from the op), its top live channels, and gamesdonequick (offline, 2.1M followers, the same description and links).

- A second page (`after` with a cursor) and the site's own search (`searchFor`) answer "failed integrity check": they want a token the site's anti-bot script makes. They were left out, not worked around. `searchUsers` and `searchCategories` answer without it.
- `broadcasterLanguages` accepts one string where a list is declared; null means any language.
