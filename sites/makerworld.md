No account is needed to search and read. Downloading and printing are done on the site or in Bambu Studio. Every call runs in the browser, about 1 to 2 seconds each after the first.

- Model page: `makerworld.com/en/models/<id>`.
- To pick something to print: `searchModels` or `topModels`, then `printProfiles` for time, weight and printer, and `getRatings` for how it went. `prints` counts finished prints, a better sign than downloads.
- In `printProfiles`, `seconds` is MakerWorld's estimate and can differ from a time in the title. `score` is 0 to 1; `ratingTotal` divided by `ratings` gives stars out of 5. `needsAms` is true when the print changes filament.
- `sort=downloadCount` or `likeCount` with words loosens the match (phone stands among headphone stands): keep `score` for precise words.
- Lists give no total; use `offset` until a page is short.
- In `getRatings` a row with `comment` instead of `score` is a comment without a rating.
- `paid` true means the model is sold.

## Maintainer notes

2026-12-24, signed out. Plain HTTP gets a Cloudflare challenge ("Just a moment..."). The pages open in Chrome with no challenge shown, and their own `/api/v1` requests are answered, so every op is tier 2.

Each parameter was tried alone on "headphone stand": 3,098 models in all, 307 in 30 days, 1,943 in category 400, and another order for each `sort` offered. Held out: model 1087279.

- `orderBy=createTime`, `license` and the print-time limits changed nothing, and `orderBy=printCount` gave no clear order, so none of them is offered.
- The categories have no list op; `getModel` names a model's own.
- `getModel` and `printProfiles` read one answer of up to 1.6 MB.
