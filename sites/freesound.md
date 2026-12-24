No account is needed to search, read and preview. Downloading the original file needs the user's own
Freesound account; `previewMp3` is a lower-quality preview.

- **Check `license` before using a sound.** `Creative Commons 0` needs no credit. `Attribution` needs one.
  `Attribution NonCommercial` rules out commercial use. `Sampling+` is an old, restrictive licence.
  `getAttribution` gives the exact credit line, with the licence version.
- For a commercial project use `filter=license:"Creative Commons 0"` or `license:"Attribution"`.
- Lists give 15 a page; `page` starts at 1. Freesound answers HTTP 429 (`rate`) to quick runs of calls, so
  requests are spaced 3 seconds apart: wait when told to.
- A search with no results, or an unknown username, answers `auth` ("login page instead of content"). It means
  nothing was found. Do not sign in for it.
- `listPackSounds` needs the pack's exact name with its id, both from `getSound`.

## Maintainer notes

2026-12-24, signed out, tier 1, from the site's HTML.

Held out: sound 379803. Title, Attribution 4.0, 16 ratings, 1,376 downloads and the date match its page. Every filter, sort
and page changed the answer. The `auth` on an empty search: every page carries a hidden sign-in form, and the
classifier tests for it before `html.empty`, so no `empty` check is recorded.
A request for page 400 got HTTP 429 after an afternoon of calls, hence `pace`; whether the depth or the rate caused it
was not tested.
