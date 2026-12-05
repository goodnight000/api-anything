# Prompts to paste into your agent

Three prompts that take a coding agent from nothing to a working call. Each one runs a real
command, so the agent needs a shell. They need Node 22.13 or newer. They work in Claude Code, Codex,
Cursor and any other agent that can run `npx`.

Claude Code users can first install the plugin from the
[README](../README.md#claude-code-plugin); skip the manual MCP registration if you do. Without the
plugin, `npx -y api-anything setup` asks which client to configure and then adds the MCP server, or
you can skip setup and use the CLI as the prompts do. Plugin details:
[.claude-plugin](https://github.com/goodnight000/api-anything/blob/main/.claude-plugin/plugin.json),
[skill](../skills/api-anything/SKILL.md).

## 1. Make a first call, with no setup

```text
Use api-anything to find the five highest-point Hacker News stories about SQLite among the results returned by the search.
Run: npx -y api-anything call hacker-news search query=sqlite --fields title,url,points --max-tier 1
It needs no account, API key or browser. List the five with their links. If "ok" is false,
tell me the reason and the next step instead of retrying.
```

You should get `"ok":true` and `"tier":1`, which means plain HTTP, with about 30 stories. Swap
`query=sqlite` for any word. The bundled sites and their operations are listed by
`npx -y api-anything sites` and `npx -y api-anything ops <site>`.

## 2. Teach it a site, then call it

```text
Teach api-anything a page it doesn't know, then use it. Keep API_ANYTHING_LOCAL_ONLY=1 set for
both commands, using the syntax for your shell. First run:
npx -y api-anything learn 'https://lobste.rs/domains/{domain}' --args domain=github.com --args2 domain=arxiv.org --args3 domain=youtube.com --site lobsters --op byDomain
Then call the new operation with a domain it hasn't seen:
npx -y api-anything call lobsters byDomain domain=nature.com --fields title,url --max-tier 1
Tell me the first three stories, and whether the second call used a browser. Tier 1 means it did not.
```

Learning loads the page in a Chromium browser (Chrome by default), so one must be installed. The
call afterward is plain HTTP. `API_ANYTHING_LOCAL_ONLY=1` keeps the new operation on your machine;
leave it set unless you explicitly choose to share, and any sharing step still asks for confirmation.

For POSIX shells, prefix each command with `API_ANYTHING_LOCAL_ONLY=1`. In PowerShell, set it for
the current session before running the two commands:

```powershell
$env:API_ANYTHING_LOCAL_ONLY = "1"
```

In `cmd.exe`, use `set API_ANYTHING_LOCAL_ONLY=1` instead.

To teach a different page, give the agent a URL with `{placeholders}` where the values go, and three
real values: yours, a second one for the saved example, and a third as a check. The
[learning guide](QUICKSTART.md#learning-an-operation) has the details.

## 3. Use it in a small script

```text
Add watch-hn.mjs to this project. It takes a word from the command line, gets the newest Hacker News
stories about it with the api-anything npm package, and prints the first five titles with links.
Run npm i api-anything, then use: import { call, shutdown } from "api-anything" and
call("hacker-news", "searchByDate", { query, type: "story" }, { maxTier: 1 }).
Check r.ok before you read r.data. If it failed, print r.reason and r.next and exit 1.
Call shutdown() when done. Then run it with the word sqlite.
```

The same call from the shell is `npx -y api-anything call hacker-news searchByDate query=sqlite type=story --max-tier 1`.
For a scheduled job, `--changes-only` prints only what is new since the last run with the same
arguments. [GitHub Actions example](ACTIONS.md)

## What these were checked against

Run on December 5, 2026 against api-anything 0.6.1 from npm, in an empty directory and an empty
`API_ANYTHING_HOME`: prompt 1's command returned `ok: true`, tier 1; prompt 2's `learn` saved the
operation and the follow-up call returned 25 rows at tier 1; prompt 3's script printed five stories.
The prompts use unpinned `npx -y api-anything`, so a later run may use a newer release. Sites
change, so the titles you see will differ and a call can fail. The result's `reason` and `next` say why.
