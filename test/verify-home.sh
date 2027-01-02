#!/bin/sh
# Checks the last live verification's failures again from this machine's address, and leaves the record
# where the next run finds it (refs/health/home). For a maintainer's machine on a home connection, once a
# day after .github/workflows/verify-live.yml: many sites refuse a datacenter's address.
# Run from a checkout of main with its dependencies installed. Needs gh (signed in, may push), jq, Chrome
# and, with no display, xvfb-run. --dry-run pushes nothing.
# What a site that fails here too sent over plain HTTP stays on this machine, the last failure of each site, in
# ~/.local/state/api-anything-live: some failures are gone by the time anyone looks.
set -eu
repo=goodnight000/api-anything
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT

run=$(gh run list -R "$repo" --workflow verify-live.yml --branch main --status success --limit 1 \
  --json databaseId --jq '.[0].databaseId')
gh run download "$run" -R "$repo" --name health --dir "$out/runner"
sites=$(jq -r '[.entries[] | select(.result == "fail") | .site] | unique | join(" ")' "$out/runner/health.json")
if [ -z "$sites" ]; then
  echo "run $run has no failure to check"
  exit 0
fi
echo "run $run: checking $sites"

# in quotes a site name would be one word
# shellcheck disable=SC2086
if [ -n "${DISPLAY:-}" ]; then
  npm run -s verify:live -- --out "$out/home" --answers "$out/answers" $sites
else
  xvfb-run -a npm run -s verify:live -- --out "$out/home" --answers "$out/answers" $sites
fi

kept="${XDG_STATE_HOME:-$HOME/.local/state}/api-anything-live"
for dir in "$out"/answers/*/; do
  [ -d "$dir" ] || continue
  site=$(basename "$dir")
  mkdir -p "$kept"
  rm -rf "${kept:?}/$site"
  cp -R "$dir" "$kept/$site"
  echo "kept what $site sent: $kept/$site"
done

[ "${1:-}" = --dry-run ] && exit 0
# one commit with no parent: the record replaces the last one, and no branch or history grows
blob=$(git hash-object -w "$out/home/health.json")
tree=$(printf '100644 blob %s\thealth.json\n' "$blob" | git mktree)
commit=$(git commit-tree "$tree" -m "Live verification from a home connection, $(date -u +%F)")
git push --quiet --force "https://github.com/$repo.git" "$commit:refs/health/home"
