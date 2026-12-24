No account is needed. Most jobs are in Hebrew, some in English. Search Hebrew and English words separately: they find different jobs.

- `searchJobs` gives 30 a page. `countJobs` gives the total in the site's words ("1,636 משרות" is 1,636 jobs); with nothing found
  `total` is missing and `searchJobs` answers `input`.
- Words also match the text of a job, so read the title before calling a job a fit.
- `city` is a number. A job in several places has `cities` and `cityLinks` instead of `place`; the number after `city=` in a link
  is that city's. `place` can be missing altogether.
- There is no region filter: with words given, the site ignores it.
- `postedAgo` is in Hebrew: "לפני 3 שעות" is 3 hours ago, "1 ימים" 1 day. `getJob` has the exact `datePosted`.
- `jobId` is the number after `JobID=` in `url`. `validThrough` is when the advert ends, often a year ahead, not a deadline
  to rely on. Pay is only in the text, when the employer wrote it.
- The search pages are large, so a search takes several seconds.
- Nothing here applies for a job.

## Maintainer notes

Verified 2026-12-24, logged out, from an empty home, tier 1.

Compared with the pages for "python": 1,636 jobs in all, 905 in Tel Aviv, 1,601 full time, 33 part time, 168 hybrid, and 30 rows on
pages 1 and 2 with no job in both for a Hebrew search. Job 8956965 (Gtech, posted 2026-12-24, three towns) equals its page.

A row's class names differ by language and by paid highlight (`job-content-top-title`, `-ltr`, `-highlight-ltr`), so the recipe
matches their beginning. Matching the plain name lost 17 of 30 rows and still looked like a good answer. The number in `#TotalJobsCount` is not
used, because the engine treats that part of the page as hidden; the banner's heading holds the same number. `region=1` with words left the total
at 1,636 although the heading named Haifa.
