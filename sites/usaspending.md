No account is needed. Amounts are US dollars. Agencies report with a delay: about 30 days for most, and
90 days for the Department of Defense.

- Search operations return prime awards with activity between `from` and `to`, largest first. Data here
  starts on 2007-10-01. `awardTypes` holds codes of one group only, contracts by default.
- `keyword` matches descriptions as agencies wrote them, often in short capitals. Try synonyms.
- `amountUsd` is what has been obligated so far; `potentialUsd` in `getAward` includes unused options.
- Track a contract: `listAwardActions` lists each change with the dollars it added or took back.
- `recipient` in a search is the name at award time. `getAward` can show a later name of the company.
- `topRecipients` adds up all actions in the period, so its totals differ from summed awards.
- Searches usually take 1 to 7 s and sometimes over 30 s, when a call times out. Try once more then.

## Maintainer notes

2026-12-24, logged out, tier 1. `verify usaspending` passed 22 of 22 from a fresh home; an earlier run had two
calls pass 30 s that took under 3 s a minute later. All ops use the public API at `api.usaspending.gov`.

- Compared: "drone" contracts, largest first, include W912CH26CA009 (Napatree, $265,382,200), which has a
  funding action of $47,807,500 on 2026-06-08. "drone" counts 2,035 contracts and 1,310 grants.
- Empty filter values are refused ("below min '1' items"), so recipient and agency searches are separate ops.
- `match` paths are the API's; the trigger page is the site's search, which sends the same requests.
