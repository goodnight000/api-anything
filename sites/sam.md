No account is needed for contract opportunities and assistance listings. Entity (company) records and
exclusions need a sign-in or are left out here.

- `searchOpportunities` covers open notices unless `active` says otherwise; use `"true,false"` to follow
  finished ones. Pages start at 0. When nothing matches, the answer is `input` with "no results for
  these args". The site stops at 10,000 results.
- NAICS and set-aside have their own operations, since the site has no "any" value for them.
- Follow a solicitation: `listHistory` gives every version, each with its own `noticeId`; `latest` is "1"
  on the current one. An award is a separate notice of type `a` with the same solicitation number:
  search for that number with `active="true,false"`.
- `description` holds HTML. Contact names, emails and phones are left out: read them on the notice's
  page, `https://sam.gov/opp/<noticeId>/view`.
- A file downloads from `https://sam.gov/api/prod/opps/v3/opportunities/resources/files/<fileId>/download`.

## Maintainer notes

2026-12-24, logged out, tier 1. `verify sam` passed from a fresh home. All ops use the JSON API behind the
site's own search (`/api/prod/sgs/v1/search` and `/api/prod/opps`).

- Compared: "drone" has 55 open notices and 1,821 closed. Notice 65f97592ab194e61b954438b03a473bf (NAMA
  Exterior Cleaning, 140D0427QP002) with its deadline and four files. Held-out c8dba496898e44058e7dbb5eddf504c6
  (357835-MTC) with three versions.
- The API answers HTTP 406 unless `accept` allows `application/hal+json`.
- An empty `notice_type` or `set_aside` matches nothing, and an empty `naics` drops notices without a
  code. `notice_type` therefore defaults to all codes, which gave the same 55.
- With no match the answer has no `_embedded`, which the engine reads as a missing list.
