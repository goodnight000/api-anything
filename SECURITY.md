# Security policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue. Use
[GitHub's private vulnerability reporting](https://github.com/goodnight000/api-anything/security/advisories/new)
on this repository. Include the version (`api-anything --version`), what you did, and what you
expected to happen.

I will reply as soon as I can. This is a small project run by one person, so I can't promise a
fixed response time.

## Supported versions

Fixes go into the latest release on npm. Older versions get no backports.

## What is in scope

API Anything runs on your machine and handles site cookies, so these matter most:

- a way for a call or a shared operation to send your cookies, tokens or arguments somewhere
  they should not go
- a shared operation that can write as you, or that skips the registry's review
- anything that makes `--local-only` send data to the catalog

How sessions are stored and what leaves your machine is written down in
[docs/REFERENCE.md](docs/REFERENCE.md#what-leaves-your-machine).
