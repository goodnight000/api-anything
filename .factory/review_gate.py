#!/usr/bin/env python3
"""CI review-gate check: enforces PR growth budget using base-branch config and ledger ref."""
import argparse, json, os, re, subprocess, sys, tomllib
from pathlib import Path

GROWTH_RE = re.compile(r"max\(\s*(\d+)\s*,\s*(\d+(?:\.\d+)?)%\s*\)")
INS_RE, DEL_RE = re.compile(r"(\d+)\s+insertion"), re.compile(r"(\d+)\s+deletion")


def git(repo_dir, *args, check=True):
    res = subprocess.run(["git", "-C", str(repo_dir), *args], capture_output=True)
    if check and res.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} failed: {res.stderr.decode('utf-8', 'replace').strip()}")
    return res


def diff_total(repo_dir, rev_a, rev_b):
    short = git(repo_dir, "diff", "--shortstat", f"{rev_a}..{rev_b}").stdout.decode("utf-8", "replace")
    return (int(m.group(1)) if (m := INS_RE.search(short)) else 0) + (int(m.group(1)) if (m := DEL_RE.search(short)) else 0)


def compute_budget(s0, growth="max(200, 50%)"):
    m = GROWTH_RE.fullmatch(growth.strip())
    if not m:
        raise ValueError(f"unsupported growth formula: {growth!r}")
    return s0 + max(int(m.group(1)), int(s0 * float(m.group(2)) / 100))


def main(argv=None):
    p = argparse.ArgumentParser(prog="review_gate.py")
    p.add_argument("--repo-dir", default=".")
    p.add_argument("--pr", default=os.environ.get("PR_NUMBER", ""))
    p.add_argument("--base-ref", default=os.environ.get("BASE_REF", ""))
    p.add_argument("--base-sha", default=os.environ.get("BASE_SHA", ""))
    p.add_argument("--head-sha", default=os.environ.get("HEAD_SHA", ""))
    p.add_argument("--event-path", default=os.environ.get("GITHUB_EVENT_PATH", ""))
    args = p.parse_args(argv)

    repo_dir = Path(args.repo_dir)
    event = json.loads(Path(args.event_path).read_text(encoding="utf-8")) if (args.event_path and os.path.isfile(args.event_path)) else {}
    pr_obj = event.get("pull_request") or {}
    pr = str(args.pr or pr_obj.get("number") or "")
    base_ref = args.base_ref or (pr_obj.get("base") or {}).get("ref") or "main"
    base_sha = args.base_sha or (pr_obj.get("base") or {}).get("sha") or f"origin/{base_ref}"
    head_sha = args.head_sha or (pr_obj.get("head") or {}).get("sha") or "HEAD"

    # Always read config from origin/<base>, never from the PR's working tree or head.
    cfg_res = git(repo_dir, "show", f"origin/{base_ref}:.factory/review.toml", check=False)
    config = tomllib.loads(cfg_res.stdout.decode("utf-8")) if cfg_res.returncode == 0 else {}
    growth = (config.get("budget") or {}).get("growth", "max(200, 50%)")
    require_ledger = bool((config.get("gate") or {}).get("require_ledger", config.get("require_ledger", False)))

    mb_res = git(repo_dir, "merge-base", base_sha, head_sha, check=False)
    mb = mb_res.stdout.decode().strip() if mb_res.returncode == 0 else git(repo_dir, "rev-parse", base_sha).stdout.decode().strip()
    current = diff_total(repo_dir, mb, head_sha)

    led_res = git(repo_dir, "cat-file", "-p", f"refs/factory/review/{pr}", check=False) if pr else None
    if led_res and led_res.returncode == 0:
        ledger = json.loads(led_res.stdout.decode("utf-8"))
        s0_raw = ledger.get("s0", 0)
        s0 = int(s0_raw["total"] if isinstance(s0_raw, dict) else s0_raw)
        # Recompute from the first-reviewed commit when it is still reachable, so an edited number in the ref cannot raise the budget.
        first, first_base = ledger.get("head"), ledger.get("merge_base")
        if first and git(repo_dir, "merge-base", "--is-ancestor", first, head_sha, check=False).returncode == 0:
            # Measure from the base recorded at first review: once main absorbs some of the PR's commits (a
            # stacked parent lands), today's merge-base would shrink the first-reviewed size and the budget.
            if not (first_base and git(repo_dir, "cat-file", "-e", f"{first_base}^{{commit}}", check=False).returncode == 0):
                first_base = git(repo_dir, "merge-base", base_sha, first).stdout.decode().strip()
            s0 = diff_total(repo_dir, first_base, first)
        budget = compute_budget(s0, growth)
        if current > budget:
            print(f"review-gate: FAIL PR #{pr} size={current} exceeds budget={budget} (s0={s0}, growth={growth})", file=sys.stderr)
            return 1
        print(f"review-gate: OK PR #{pr} size={current} budget={budget} (s0={s0}, source=ledger)")
        return 0

    if require_ledger:
        print(f"review-gate: FAIL PR #{pr} missing ledger ref refs/factory/review/{pr} and require_ledger=true", file=sys.stderr)
        return 1

    print(f"review-gate: NOTICE no review ledger found and require_ledger=false; passing PR #{pr} (size={current})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
