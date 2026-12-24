No account is needed. Searches cover every Fandom wiki. Pages can be read on four: Star Wars, One Piece, Marvel and Minecraft.

- Start with `searchWikis` for a topic; its `id` is the `wikiId` `searchPages` takes. When the wiki is unknown, `searchAllWikis` searches them all; results include small and fan-fiction wikis, so check `wiki`. For other wikis, the search gives the snippet and the page's `url`.
- `title` is the page's title with its spaces, as search and the category ops return it. Pick the ops of the wiki the page is on: `starwars...` (wikiId 147), `minecraft...` (2294461), `onepiece...`, `marvel...`.
- The `...Infobox` ops are the quickest way to facts. `infobox` is a list: `label` and `value` pairs, images, and groups whose `value` is a list of the same. A page without one has no `infobox`; `missing: true` means no such page.
- The `...Page` ops answer wikitext: `[[links]]` and `{{templates}}` are markup, not text. Read section 0, then the section you need. A section past the last one answers class `input`.
- Marvel titles carry the universe: `Peter Parker (Earth-616)`.
- Search snippets hold `<b>` marks. Pages are written by fans.

## Maintainer notes

2026-12-24, signed out, over plain HTTP. Searches go to services.fandom.com; pages come from each wiki's own `api.php` (MediaWiki), which answers while the article pages give a plain fetch a Cloudflare challenge. The Creeper infobox (health 20, hostile, the damage figures and 7 categories) matches the page in Chrome.

- One op for any wiki is not possible in a shared spec: the wiki is the host, and `vetShared` refuses `https://{wiki}.fandom.com` ("has no public host"). It did work locally as a tier-3 op with `{wiki}` in the trigger. So the page ops are repeated for four large wikis; add another by repeating its three ops with the new host.
- `prop=extracts` (plain text) exists on minecraft only, not on starwars or eldenring, so the page ops read wikitext.
