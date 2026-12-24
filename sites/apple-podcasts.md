No account is needed. Ratings, reviews, charts and search results belong to one `country` (default `us`),
so say which one you quote.

- Searches return the first results only (`limit` up to 200). Apple ignores an offset, so there is no page 2.
- `listEpisodes` is the show's page: about 8 newest, subscriber-only ones included (`free` false).
  `listFreeEpisodes` goes back up to 200 but **leaves out subscriber-only episodes**, which for some
  publishers is most of the archive. Its first row is the show itself, and `durationMs` is only right on episodes.
- `listReviews` is the 10 or so reviews the show's page displays, not all of them.
- In `topEpisodes`, `publisher` is the publisher; the chart does not name the show. `getEpisode` does.

## Maintainer notes

2026-12-24, signed out, tier 1. Show and episode ops read podcasts.apple.com pages (JSON-LD and the embedded
page data). Search and `listFreeEpisodes` use Apple's public iTunes Search API, charts its public RSS API. Apple
documents about 20 searches a minute, hence `pace`.

Held out: The Ezra Klein Show (1548604447). Its name, 4.3 rating, count of 14,827 and newest episodes match the page. The
`topShows` order matches podcasts.apple.com/us/charts. Failed: `offset` on the Search API returned page 1 again
and was removed; the lookup API gave 4 episodes where the page listed 8 (the missing ones are `PSUB`).
`getEpisode` sends a fixed show id: Apple redirects to the episode's own show.
