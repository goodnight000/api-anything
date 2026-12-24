No account is needed. Everything here is what a signed-out visitor sees, which is less than a signed-in one.

- `searchPosts` returns up to 20 posts Threads ranks top, not the newest. Check `posted` for "this week". It covers popular
  posts only: **an empty list does not mean nobody posted**. Try a shorter query (`obsidian` finds 20 posts,
  `obsidian app` none). Matches are loose, so check that `text` names the product.
- `posted` is seconds since 1970 (UTC).
- The page's repost number is `reposts` plus `quotes`.
- `listPosts` gives about 4 posts and `listReplies` up to about 20, with no next page.
- `getPost` and `listReplies` need the author's handle and the post `code`, both returned by the lists.
- Image links expire. Heavy use may bring up a login wall, which answers `auth`.

## Maintainer notes

2026-12-24, signed out, tier 1. The ops read the JSON that threads.com puts in its server-rendered pages. It is there only when
the request carries a browser's navigation headers (`sec-fetch-*`); without them the page is an empty shell.

Compared in a browser: post DhV9XLaHwIA showed 807 likes, 22 replies, 77 reposts and 16 shares; the op had returned 806, 22, 67 + 10
quotes and 16 minutes before. The first results for `figma` match the search page. Searches that came back empty did so
twice, and the page said "No results". Held out: `natgeo`. Failed: `serp_type=recent` is not in date order and
`filter=recent` is dropped by a redirect, so neither is offered.
