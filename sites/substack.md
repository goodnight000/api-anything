No account is needed.

- Start with `searchPublications` (by name or topic) or `searchPosts`, then pass `publicationId` to `listPosts`
  and `postId` to `getPost`.
- `searchPublications` lists writers. One without a publication has no `publicationId`, name or subdomain.
  `subscribers` is a display string.
- `audience` is `everyone` for a free post and `only_paid` for a paid one, whose `bodyHtml` is only the preview.
- `searchPosts` ranks loosely: rare words still return popular, weakly related posts. Check the title.
- For the next page pass `nextPage` as `cursor`.
- The text of comments cannot be read, only their count.

## Maintainer notes

2026-12-24, signed out, tier 1, from substack.com's own JSON (`top/search`, `reader/feed/publication/<id>`,
`posts/by-id/<id>`, `profile/search`). Numeric publication ids avoid the missing host slot noted on 2026-11-01.

Held out: post 230231957. Title, subtitle, 663 likes and 64 comments match its page, and `listPosts` for
publication 35345 has the order of noahpinion.blog/archive. Failed: `post/<id>/comments` answers 404 on substack.com and works
only on each publication's own host; `publication/search` answered once, then only empty lists; `post/search` is always empty.

Verified 2026-11-01, signed out: `searchPublications` learned with `rust` and `climate`, held out `astronomy`.
