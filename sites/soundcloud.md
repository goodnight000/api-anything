No account is needed. The first search and the first `listArtistTracks` open a browser once to read the key
SoundCloud's own player uses; later calls are plain HTTP until it expires.

- **`license` is what the uploader ticked, not proof they own the music.** Re-uploads of famous songs are often
  tagged `cc-by`. Before using a track, check that the artist made it: read the description, the artist's other
  uploads and the play count.
- `cc-by` needs a credit: title, artist, link and licence, e.g. "Title by Artist (soundcloud.com/...), CC BY".
  `-sa`: share your work under the same licence. `-nd`: no changes, so no video or remix. `-nc`: not commercial.
- `downloadable` true means the artist offers the file on the track page, usually to signed-in users.
- For the next page pass `nextPage` as `offset`. In `listArtistTracks` it is a marker, not a number, and a page
  can hold fewer tracks than `limit`.
- `getTrack` takes the two parts of the link: `artistHandle` and `trackSlug` in a search.
- Comment text, playlists and charts are not covered.

## Maintainer notes

2026-12-24, signed out, tier 1. Search calls api-v2.soundcloud.com; `listArtistTracks` calls the embed player's
api-widget.soundcloud.com, whose page takes the numeric id. Each has its own `client_id`, kept as a session reference because
SoundCloud marks it as expiring. `getTrack` and `getArtist` read the page's embedded data with no key.

Compared: over 50 results each, `to_share` gave nc, nd and by licences, `to_use_commercially` only by, by-sa and by-nd, and
`to_modify_commercially` only by and by-sa. Lofi Girl's uploads and a second NASA track were the held-out reads. Failed: an empty
`filter.*` answers "invalid parameter", so the filters are a separate op. The captured DataDome header was
removed; requests answer without it.
