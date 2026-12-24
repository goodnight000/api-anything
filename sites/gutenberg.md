No account is needed. Books are in the public domain in the USA; check the law elsewhere.

- There is no search here: the site asks programs not to use its search page. Find a book by author
  (`browseAuthors`, then `listAuthorBooks`), bookshelf, subject or popularity. If another site knows the
  book's Gutenberg number, pass it straight to `getBook` or `readBook`.
- `browseAuthors` lists thousands of names for most letters. The first answer is cut; read on in the
  stored result. Headings that are only cross references are left out.
- `listAuthorBooks` takes the `authorId`, also the number at the end of `getBook`'s `authorUrls`.
- `readBook` returns the whole book as text, so the first answer is cut. `headings` lists its chapters.
- `downloads` in lists counts the last 30 days. `listTopBooks` holds three lists of 100 in a row.

## Maintainer notes

2026-12-24, logged out, tier 1. `verify gutenberg` passed from a fresh home. All ops read public pages.

- robots.txt disallows `/ebooks/search`, and that page says "DON'T USE THIS PAGE FOR SCRAPING", so search is
  left out on purpose. The other paths used are allowed. `pace` is 2 s.
- Compared: 2701 is Moby Dick by Melville, 102,671 downloads, released Jul 1, 2001; shelf 68 starts with The
  War of the Worlds. Held-out 1342 is Pride and Prejudice.
- `readBook` uses the generated HTML edition, `/cache/epub/<id>/pg<id>-images.html`. Audio books have none.
