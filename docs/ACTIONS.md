# Use it in GitHub Actions

A workflow can call a bundled operation with `npx`. No account, API key or browser is needed for a
read that answers over plain HTTP, and `--max-tier 1` keeps a call from starting one.

[`examples/github-actions/hn-mentions.yml`](../examples/github-actions/hn-mentions.yml) is a complete
workflow. Once a day it searches Hacker News for the words you give it and writes the ten newest
stories to the run's summary page:

```yaml
- uses: actions/setup-node@v5
  with:
    node-version: 22
- run: |
    npx -y api-anything call hacker-news searchByDate "query=$QUERY" type=story \
      --fields title,url,objectID,created_at --max-tier 1 > hn.json
```

Copy it to `.github/workflows/` in your repository. The other half of that example is a `jq` line that
turns the JSON into a list.

## Keep the rows as a file

`--out` writes the rows as csv, tsv, jsonl or json, so a workflow needs no `jq` step to turn the answer
into a table:

```yaml
- run: |
    npx -y api-anything call hacker-news searchByDate "query=$QUERY" type=story \
      --fields title,url,created_at --max-tier 1 --out stories.csv
- uses: actions/upload-artifact@v4
  with:
    name: stories
    path: stories.csv
```

A failed call writes no file and exits non-zero, so the upload step does not run. The formats are in
[REFERENCE.md](REFERENCE.md#rows-as-csv-tsv-or-jsonl---format-and---out).
## Things to know

- **Node 22.13 or newer.** `setup-node` with `node-version: 22` installs a recent 22.
- **Results are JSON on stdout.** `"ok": true` means data; otherwise `reason` and `next` say why. Check
  `ok` before you use `data`, as the example does. A failed call exits non-zero, so the step fails.
- **A runner is a cloud address.** Some sites answer GitHub's runners with a challenge instead of data
  (Booking, YouTube video pages and Allrecipes, for example). Hacker News, GitHub, arXiv and other
  open APIs are fine. The daily [live verification](../.github/workflows/verify-live.yml) shows which
  bundled operations pass from a cloud address. Its tracking issue lists the current failures.
- **Pin what you run.** `npx -y api-anything` takes the newest release. Use `npx -y api-anything@0.6.0`
  to hold a version.
- **Respect each site's terms.** You are responsible for how a scheduled read uses a site.

Other ideas that fit the same pattern: `--changes` to print only what is new since the last run (keep
the home directory in the workflow cache), or the [watcher example](../examples/watch.mjs).
