No account is needed to read. Downloading a file needs a Nexus Mods account, on the site.

- `game` is the name in Nexus Mods URLs (`skyrimspecialedition`, `stardewvalley`): `searchGames` finds it. `gameId` is its number, which `getModFiles` takes; `getMod` returns it, and searches have it as `game.id`.
- Chain: `searchGames` to `searchMods` or `topMods`, then `getMod` with `game` and `modId`, then `getModFiles` with `gameId` and `modId`. `topCollections` gives the `slug` `getCollection` takes.
- `searchMods`, `topMods`, `searchGames` and `topCollections` answer `{total, ...}` with the list inside; `total: 0` means nothing matched. Use `offset` for the next page.
- `searchMods` matches letters anywhere in the name, so `map` also finds SMAPI.
- `since` in `topMods` is Unix seconds: the most endorsed mods published since then.
- `requiresMods` is what the author lists. An entry with only a `url` is hosted elsewhere.
- `getModFiles` is oldest first, and a popular mod has hundreds: ask for `fields` such as name, version, category, uploadedAt, and take `category` MAIN.
- `rating` of a collection is the percentage of users it worked for.
- Adult mods and collections are left out of lists.

## Maintainer notes

2026-12-24, signed out, over plain HTTP to api.nexusmods.com/v2/graphql, Nexus Mods' public GraphQL API, which answers without a key. A plain fetch of www.nexusmods.com is answered with a Cloudflare challenge; the pages opened normally in Chrome, with nothing solved. Compared there: Skyrim SE mod 266 (version 4.4.0, endorsements 484,393 on the page and 484,401 from the op minutes later, updated 4 December 2026) and the first Stardew Valley collection (5k endorsements, 791.8k downloads, 105 mods, 443.1 MB).

- The `WILDCARD` operator is a plain substring match, needs 2 characters, and takes no `*`. An optional game or category goes through `facets`, where null means any; a `filter` entry cannot be left out by a param.
- `createdAt` filters take Unix seconds. An ISO time is a 400 from the search engine, and a bare date matches nothing.
- The list ops answer an object to carry `total`, so they declare no links.
