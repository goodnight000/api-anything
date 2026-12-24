No account is needed. This is Germany's largest public job board. Search in German; results and field names are German.

- `searchJobs` gives 25 a page; `countJobs` takes the same filters and gives the total and the most common occupations.
  Nothing found answers `input` ("embedded data not found") in `searchJobs`; `countJobs` then says 0.
- `was` can also be an employer's name. `wo` left out searches all of Germany.
- `veroeffentlicht` is the first publication, `geaendert` the last change, `beginn` the start date.
- Pay: `verguetung` says what is given: `STUNDENLOHN` (per hour), `JAHRESGEHALT` (per year), `KEINE_ANGABEN` (not published). The
  amount in euros is `gehaltVon` to `gehaltBis`, or `festgehalt` when it is one figure. Apprenticeships have
  `ausbildungsverguetungJahr1` to `3`, per month, in `getJob`.
- `vertragsdauer`: `UNBEFRISTET` is permanent, `BEFRISTET` fixed-term. `zeitarbeit` true is agency work.
- `externeURL` is where to read on and apply, when the job comes from another site. Otherwise the page is
  `https://www.arbeitsagentur.de/jobsuche/jobdetail/<referenznummer>`. A closed job answers `input`.
- Contact persons and street addresses are not returned.

## Maintainer notes

Verified 2026-12-24, logged out: `verify` passed 10 of 10 from an empty home, tier 1.

All three read the state the server puts in the page (`<script id="ng-state">`), so the board's separate API and its client key are not
used. Compared with the visible page: Elektriker in Dresden within 10 km, "168 Jobs" on both. For Koch in Berlin: 200 jobs, 33 in
the last 7 days, 65 part time, 26 fixed-term, 40 apprenticeships, 9 with three filters at once, so each filter is read. Of
100 jobs from four searches, 60 published pay.

An `arbeitgeber` query param found nothing for a large Berlin employer, so it is not offered. `size` is ignored: always 25.
