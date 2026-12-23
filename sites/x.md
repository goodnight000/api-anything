No account is needed.

- An unknown handle and a post that is gone both return `input`.
- `listUserPosts` returns what X shows a logged-out visitor: the account's 4 or 5 newest posts of its own. The
  pinned post, reposts and replies are not in the list, and there is no second page.
- `getUser`'s `verification.verified_type` (`"Business"`, `"Government"`) is missing for an account
  without a typed badge.
- `getUser`'s `avatar.image_url` is the `_normal` (48 px) size. Replace `_normal` with `_400x400` for
  a larger one.
- `getTweet` takes the decimal ID from a post's URL, as a string, or an `id` from `listUserPosts`. In both,
  `created_at_ms` is milliseconds since the epoch, `views` is text and missing on old posts, and `media` holds
  image addresses. The post's page is `https://x.com/<handle>/status/<id>`. Replies' text, quoted posts and
  video files are not returned.
- All three send X's public bearer, which X could rotate. Then X answers 400 "Bad Authentication
  data" (code 215), and the call re-learns the bearer from the page (a browser run, once).

## Maintainer notes

Verified 2026-09-27, logged out, from a US IP. `api-anything verify x` passes, and `getUser` was called
from a clean `API_ANYTHING_HOME` using only this bundled spec: tier 1, no cookies, no browser.

| op | args | returns | tier |
|---|---|---|---|
| `getUser` | `screen_name` (example `nasa`) | `rest_id`, `core.name`, `core.screen_name`, `core.created_at_ms`, `profile_bio.description`, `location.location`, `relationship_counts.followers`/`following`, `tweet_counts.tweets`, `verification.*`, `privacy.protected`, `avatar.image_url`, `banner.image_url` | 1 (GraphQL GET, about 150 ms) |
| `getTweet` | `tweetId` (example `1354143047324299264`) | `id`, `text`, `author`, `handle`, `created_at_ms`, `lang`, `likes`, `reposts`, `replies`, `quotes`, `bookmarks`, `views`, `media` | 1 (GraphQL GET, about 100 ms) |
| `listUserPosts` | `screen_name` (example `nasa`) | per post, the fields of `getTweet` but `author` and `handle` | 1 (GraphQL GET) |

```sh
api-anything call x getUser screen_name=spacex
api-anything call x listUserPosts screen_name=OpenAI
api-anything call x getTweet tweetId=20
```

### How it works

- **getUser** sends `GET api.x.com/graphql/<queryId>/UserByScreenName?variables={"screenName":...}`
  with the public web-app bearer (the same constant X's JavaScript sends for every logged-out
  visitor) and a browser user agent. Guest token, cookies and `x-client-transaction-id` are not
  needed for this query, so they were removed from the spec by hand.

### How getUser was learned

In September a hard load of `x.com/<screen_name>` made no `UserByScreenName` request: X's frontend ran it
server-side. An in-app navigation does send it, and `--soft-from` now navigates through the
app's router (history API + `popstate`) instead of a full page load:

```sh
api-anything capture https://x.com/nasa --soft-from https://x.com/spacex --example screen_name=nasa
api-anything add x getUser --from <capture> --pick-request <id> --example screen_name=nasa --public authorization \
  --extract data.user_result_by_screen_name.result --pick rest_id,core.name,...
```

`--public authorization` keeps X's public web-app bearer literal (every logged-out visitor's
browser sends the same one) and lets `export` write it. The guest token and
`x-client-transaction-id` headers were removed by hand: the bearer plus a browser user agent is enough.

### Known limits

- **Healing.** A rotated queryId returns 404 "Query not found" (drift). Until X's pages lost their data, the
  browserless rescan found the new id in the document. Now a recapture does: with the ids of `getUser` and
  `getTweet` broken on purpose on 2026-12-23, both healed in one call (5 s and 3 s), and so did `listUserPosts` (4 s).
- **Unknown handle:** `getUser` gets `200 {"data":{}}`. api-anything replays the example handle, which
  still answers, and returns `input` in about 1 s, with no heal and no browser.
- If you query `spacex` itself, the soft-nav trigger's neutral page is the target page. This only
  matters for recapture.
- Protected, suspended and logged-in-only fields were not tested.

## 2026-12-23: X's pages lost their data

`https://x.com/<handle>` and `/status/<id>` now answer a 17 KB shell to every logged-out visitor: no `<meta>`
tags, title "X". `getProfile` and `getTweet`, which read those tags, answered `drift`.

- **getTweet** was learned again from the request the page now sends,
  `GET api.x.com/graphql/<queryId>/TweetResultByRestId?variables={"restId":...}`. The public bearer and a
  browser user agent are enough, so the guest token and `x-client-transaction-id` were left out by hand. The
  learned shape holds only what three posts share (`20`, `1354143047324299264`, `2116263878807998722`): the view
  count and the media fields are not on every post. A deleted post gets `200` with no `result`; the example
  still answers, so the call returns `input`. A post longer than 280 characters
  has its whole text in `note_tweet`, and `details.full_text` is cut, so `text` is the
  first where a post has it (of two picks of one name, the later one found wins).
- **getProfile** was removed. `getUser` has the same facts, with the join date as a number, and the follower counts.
- **listUserPosts** is new. `UserOriginalsTimeline`, which used to answer logged-out visitors with an empty 404,
  now answers with 5 entries, and with the public bearer alone. `TimelineAddEntries` holds the newest posts;
  the pinned one is in an instruction of its own, which the extract path does not read.
- `api-anything verify x`: 8 of 8, tier 1, logged out.

## 2026-12-12: the web-app bearer is X's, and X rotates it

The `authorization` header is X's public web-app bearer, not an account's: it is in the spec on purpose, needs
no user credential, and any caller may send it. It is also the first thing X rotates. When all three ops answer
`auth` or `error` with no data, suspect that line before the wall. Re-learn one `getUser` call in the browser to
take both the bearer and the queryId.
