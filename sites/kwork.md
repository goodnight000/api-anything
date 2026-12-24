No account is needed. Prices are in Russian roubles and text is in Russian, so search in Russian (`логотип`, not `logo`).

- `price` is the starting price of a service. `getService` has the packages and the paid extras: compare those.
- Is the seller any good? `getSeller` with `seller` from a result: `onTimePercent`, `repeatOrdersPercent`, `ordersDone`. Then
  `getSellerReviews` with `kind=negative`. `sellerLevel` is 0 to 3 (3 is the highest).
- `sellerRating` is out of 5 and is close to 5.0 for most sellers, so weigh the review count and the negative reviews more.
- `priceRange` is one arg: `1000_3000`, `20000_` or `_500`.
- A service's reviews and its seller's reviews are different lists. For older ones raise `offset` by `limit`.
- `listProjects`: `budget` is what the buyer wants to pay and `acceptableUpTo` the most they allow. `minPrice` compares with
  `acceptableUpTo`. Without a category, old jobs can come first. `maxDays` and `acceptableUpTo` can be missing.

## Maintainer notes

Built and checked on 2026-12-24, signed out. Everything answers at tier 1.

- `search` is the form post behind the page's "Показать еще" button. It changes nothing. With `onePage=1` it answers one page;
  without it, and in the page's own address, page 2 holds pages 1 and 2 together. The capture tool stops this post as a
  possible write, so it was written by hand from the stopped request.
- `getService` opens `/service/<id>/x`, which redirects to the service's address. It, `getSeller` and `listProjects` read
  `window.stateData` in the page. The review ops are the posts the service page makes.
- An empty `price-to` on `/projects` means zero and hides every job, so `maxPrice` has a default. Empty filters in `search` are
  neutral.
- Names of reviewers and buyers are in the answers and are left out of the recipes.
- Compared with the page in a browser: seller `yantu` (5.0, 3347 reviews, 5492 orders, 99% completed, 99% on time, 52%
  repeated, six skills, joined 21 December 2015) and service 444669 (title, category, description), both held out. Each
  `search` and `listProjects` param was sent alone on `перевод` and on the unfiltered job list, and changed the answer as it
  should.
