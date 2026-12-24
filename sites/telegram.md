No account is needed. Only public channels with web preview on can be read. Groups, private channels and
people's accounts answer `input`, like a misspelled handle.

- Lists give 20 posts a page, **oldest first within the page**, and the first page is the newest one. For
  older posts pass the lowest `id` you have as `before`. An empty list means you have passed the first post.
- `views` is rounded by Telegram (`1.88M`). `reactions` holds each emoji with its rounded count; a custom
  emoji shows the count alone. `edited` is there only on an edited post.
- `photos` holds links to the post's photos on t.me, not image files.
- `getChannel` gives `counterValues` and `counterNames` in the same order (subscribers, photos, videos, links).
- There is no search across all of Telegram: name the channel.

## Maintainer notes

2026-12-24, signed out, tier 1. The ops read the HTML of `t.me/s/<channel>` (`?before=`, `?q=`) and, for one
post, `t.me/<channel>/<id>?embed=1&mode=tme`.

Held out: `durov/284` (its text and 4.07M views are what t.me/s/durov/284 shows), `bbcrussian` (newest page) and a
search for `privacy` in `durov`. `before` moved both lists back. `nasahubble` has no preview and answered `input`.
Paging is not declared as `paging`: the next value is the lowest id in the HTML, and `paging.next` reads JSON only.
