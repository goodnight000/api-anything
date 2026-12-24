No account is needed. Pages are server-rendered HTML, read as the site shows them.

- Ids chain: `searchAnime`, `topAnime`, `seasonAnime` and `getRecommendations` give an anime `id` for `getAnime`, `getEpisodes`, `getRecommendations` and `getReviews`. `searchManga` and `topManga` give a manga `id` for `getManga`; the two kinds of id are not interchangeable.
- Numbers are the page's text: `"3,190,432"` members, `"8.03"`. In `seasonAnime` members are rounded (`"834K"`). A score of `N/A` or `-` means too few votes.
- Search dates are MM-DD-YY, with `??` for an unknown part.
- `offset` counts rows, not pages: 50 a page in searches and rankings, 100 in `getEpisodes`.
- A search with no match answers class `input` or an empty list. An id MyAnimeList does not have is `input`.
- `rating` in `getEpisodes` is a poll out of 5, unlike the site's score out of 10. `mark` is Filler or Recap and is absent otherwise.
- `streaming` names the services the page lists, which depend on the country the call comes from.
- Reviews are the opening the page shows; `url` has the whole text.

## Maintainer notes

2026-12-24, signed out, over plain HTTP. Specs written by hand from the pages. `getAnime` 5114 was compared with the page in Chrome: score 9.11, 2,360,327 votes, popularity #3 and 3,767,306 members agree. Search filters (movie type, score sort, minimum score, not yet aired) each changed the rows, and `offset` 50 in the airing ranking starts at rank 51.

- Every page loads the reCAPTCHA script. MyAnimeList answers 404 for a search with no match and for an unknown id, and a non-2xx page with that script and no data reads as a CAPTCHA wall, which cools the whole site down for 10 minutes. The `notFound` html field finds the page's own "No titles that matched" or "404 Not Found" text, so the classifier sees an ordinary page. `pick` drops the field. Keep it.
- The rank on the page is followed by a footnote mark (`#729` then a superscript 2), read as `#7292`; the regex takes the mark off.
- `offset` is not declared as `paging`: the engine asks for the value plus one as the next page, and a short search answers 404 for that.
