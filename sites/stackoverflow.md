No account is needed. The API allows 300 requests a day from one network address without a key.

- Start with `searchQuestions`, then `listAnswers` with its `questionId`. `sort=votes` finds the canonical
  question; `relevance` is closest to the site's own search.
- Several `tags` are separated by semicolons and must all be present.
- Times are Unix seconds. Titles and names hold HTML entities (`&quot;`), and `body` is HTML.
- `closedReason` is there only for closed questions, `acceptedAnswerId` only when an answer was accepted. The
  accepted answer is not always the best scored one.
- Long answers fill the output: `listAnswers` returns 3 a page by default.
- Text is licensed as `license` says (CC BY-SA): name the author and link the question when quoting.

## Maintainer notes

Verified 2026-12-24, logged out, all at tier 1, with Stack Exchange's public API 2.3 (`api.stackexchange.com`).

- stackoverflow.com itself answers plain HTTP with a Cloudflare challenge (403) but opened in Chrome.
- Compared: question 231767 with its page in Chrome (score 13140, 51 answers, 3.5m views).
- Every optional param was changed alone and changed the answer. `minAnswers` was proved on
  `python list` by newest: 0 to 1 answers without it, 3 or more with 3.
- `/related` ignores `page`, so `listRelated` has no paging.
- The API can answer `backoff`, which the operations do not return.
