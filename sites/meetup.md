Signed-out public reads.

- `searchEvents` finds events by keywords, place and dates: the first page only (about 20 to 35), by Meetup's own relevance. Narrow the dates or keywords to see others. Its `startDate` is UTC; `eventSchedule` gives the local time. `mode` is Offline, Online or Mixed. A missing `venue` is often shown only to group members.
- Pass `namespace` and `eventId` from one row together to `eventSchedule`.

Use a public group URL namespace for listGroupEvents. It returns the event cards selected on that group's home page in source order, including cards in past-event sections. Duplicate cards can link to the same event. This is a partial advertised collection, without a completeness, ranking or availability guarantee. Schedule is literal local wording and can omit the year. Keep each returned namespace/eventId pair together when calling eventSchedule. Discovery links retain their observed group context; eventSchedule retains its fixed home_logged_out_near_location context.

Use the namespace and event ID together from a public Meetup event URL for eventSchedule. The start includes its UTC offset; schedule is the event page's local wording. This reads the advertised schedule without confirming the event will happen. No attendance, cancellation, recurrence expansion, organizer, location or contact data.

## Maintainer notes

### 2026-12-24, signed out: search

`searchEvents` reads the event JSON-LD list of `/find/?source=EVENTS` at tier 1. `customStartDate` and `customEndDate` are sent with the page's own `-05:00` offset, so a day's edges are US Eastern. Held out: board games in London, 10 to 24 January 2027: 24 events, all inside the dates; `eventType=online` kept only the online ones, 13. The names and times of the first events matched the rendered page. More results load through a GraphQL cursor on scroll, which was not learned.

### Earlier

Checked signed out on 2026-10-28. Genuine exact-document A/B captures cover https://www.meetup.com/ananda-yoga-and-guided-meditation/ and https://www.meetup.com/vibe-code-la/. All six and three cards respectively passed independent field, identity and order comparisons before opening reserved D, https://www.meetup.com/la2jp-los-angeles-japan/. Its four cards matched a separate tier-1 response from an initially empty home whose first send had no Cookie or Authorization. Later calls used only guest cookies issued to that isolated home. All four original/new stored cases passed at tier 1 with current operation hashes. A newly discovered pair, ananda-yoga-and-guided-meditation / 316899021, fed unchanged eventSchedule; title, offset-bearing start and literal schedule matched a separate genuine frontend capture. Its source query was group_upcoming_events, while the stored operation retained home_logged_out_near_location. No selector or original case changed. Exact candidate, cold input, tested exports and saved JSON are byte-identical.

The whole eventSchedule operation and its original two cases remain identical, hash 7ecbd4c60b67ee9f. Its earlier provenance is docs/research/discovery/community-broad-r6.md. Current evidence, hashes, process-receipt limitation and pending parent gates are in docs/research/discovery/meetup-discovery-qualified-r1.md. SSR capture allows only the exact document GET and aborts other resources; inline scripts may run, so a fully hydrated GUI is not proved. Collection machine datetime attributes were not selected. Official Meetup GraphQL documents authenticated access; no protected query, token or login was used and no absence-of-API claim is made.
