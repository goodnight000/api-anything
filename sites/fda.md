No account or key is needed. openFDA allows 1,000 calls a day per IP address without a key. Its data is not
validated for medical decisions: check a recall or label on fda.gov before acting on it.

- `query` is openFDA syntax: `field:word`, `field:"exact phrase"`, AND and OR in capitals. Two words side
  by side mean either one, so quote phrases. No match answers `input` (HTTP 404).
- `countMatches` gives the total of any query. Lists stop at `skip` 25,000: narrow by date.
- Track a recall: `status` goes from Ongoing to Completed to Terminated. One event (`eventId`) can hold
  many `recallNumber`s. Reports come weekly, days to weeks after the firm's own notice.
- `from` and `to` are dates as YYYYMMDD, and dates come back that way (shortages as MM/DD/YYYY).
- Adverse event reports are unverified and do not show that a drug caused a reaction. In them 1 is yes and
  2 is no, and the same case can be reported twice. `reporterType`: 1 physician, 2 pharmacist, 3 other
  health professional, 4 lawyer, 5 consumer.
- Several companies relabel one drug, so `searchLabels` returns several labels per brand.

## Maintainer notes

2026-12-24, logged out, tier 1. `verify fda` passed 26 of 26 from a fresh home. All ops use `api.fda.gov`.

- Compared: metformin has 91 drug recalls, the newest D-0657-2026 (Synjardy XR, Class II, reported
  2026-07-08). Ozempic has 12,900 reports received in 2024, and nausea is the reaction named most.
  Held-out NDA218316 is Wegovy.
- `classification:"Class"` matches all three classes, so it is the default.
- `patient.drug.openfda.*` fields found nothing that day; `patient.drug.medicinalproduct` works.
