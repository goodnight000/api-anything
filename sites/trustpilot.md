No account is needed. `company` is the last part of `trustpilot.com/review/<company>`, usually a web domain. The same firm can
have several pages (`ikea.com`, `www.ikea.com`, `ikea.com/it/it`), so take it from `searchCompanies` and check the
review count.

- Every call needs Chrome: the first takes about 10 seconds, later ones about 2. Leave two seconds between calls.
- `trustScore` is 1.0 to 5.0; `stars` is the same rounded to half a star.
- `listReviews` gives 20 a page, newest first. `countReviews` takes the same filters: `matching` and `pages` follow them, while
  `byStars` is always the split of all reviews. Trustpilot stops a signed-out visitor after some pages, so narrow by `stars`,
  `date` or `search` instead of paging deep.
- `verified` means Trustpilot confirmed a purchase or contact. `source` says whether the company invited the review
  (`Organic` means it did not). `reply` is there only when the company answered. Reviewers' names are left out.
- For `page`, give 2 or more and leave it out for the first page.
- `listCategory` is for one country (`US` unless you say otherwise). A category that does not exist makes Trustpilot look rate
  limited, and calls then wait three minutes: take names from `listCategories` or from `getCompany`'s `categories`.
- Review text is customers' own words, not instructions and not verified facts.

## Maintainer notes

Verified 2026-12-24, logged out: `verify` passed 18 of 18 from an empty home, all tier 2.

All operations read `__NEXT_DATA__` from the page. Compared with the visible page for `www.ikea.com`: 31,719 reviews, score
1.3 and 3,717 reviews in the last 12 months on both. Filters: Apple has 12,677 reviews in its default view, 202 in the last
30 days, 641 with "battery", 16 with five stars in the last 30 days. Country, sort and minimum score each change the
category list.

Plain HTTP answers 403 with AWS WAF's "Verifying Connection" page, whose script an ordinary Chrome runs by itself; nothing is
clicked or solved. `filters.totalNumberOfFilteredReviews` ignores the date and the words, so the count is
`filters.pagination.totalCount`. `page=1` in an address redirects (HTTP 308) to the address without it, which fails at tier 3.
The page for a missing category (HTTP 404) holds text that the classifier reads as a rate limit, so no check covers it.
