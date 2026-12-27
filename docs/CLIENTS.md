# Client configs

The MCP server is one command: `npx -y api-anything mcp`. `npx -y api-anything setup` writes the entry
for the clients it finds (see [QUICKSTART.md](QUICKSTART.md#setup)), in [a form of its own](#what-setup-writes).
This page is for adding it by hand, or to a client `setup` doesn't cover. Every client below needs Node 22.13 or newer.

The entry is the same shape almost everywhere:

```json
{
  "mcpServers": {
    "api-anything": { "command": "npx", "args": ["-y", "api-anything", "mcp"] }
  }
}
```

Restart the client after you add it, then ask something like *"What does Goodreads rate Piranesi?"*.
The first call downloads the package, which can take a few seconds. If a client's startup timeout is
short, see [client timeouts](QUICKSTART.md#client-timeouts).

**If the client can't find `npx` or `node`.** Desktop apps often start without your shell's `PATH`, which
is a common problem with Node from nvm or Homebrew. Print an entry with absolute paths and use that:

```sh
npx -y api-anything mcp --print-config
```

It prints JSON entries for Cursor, Claude Desktop and OpenCode, the `mcp_servers` entry for Hermes, and add commands for
Claude Code, Codex, Gemini CLI and VS Code. The Cursor entry works as is for the clients below that use
`mcpServers`. Flags you pass (`--allow-writes`, `--sites goodreads`) go into the entry, and so do
`API_ANYTHING_HOME` and `API_ANYTHING_BROWSER` when you have them set.

After `npm install -g api-anything`, the command is `api-anything mcp`, without `npx -y`.

## Claude Code

```sh
claude mcp add --scope user api-anything -- npx -y api-anything mcp
```

Or install the plugin, which adds the MCP server and the skill:

```text
/plugin marketplace add goodnight000/api-anything
/plugin install api-anything@api-anything
```

Check with `claude mcp list`, or `/mcp` inside a session.

## Cursor

One click: [Add to Cursor](https://cursor.com/install-mcp?name=api-anything&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImFwaS1hbnl0aGluZyIsIm1jcCJdfQ%3D%3D).
Cursor shows the command and asks before it installs.

By hand, put the JSON entry above in `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` in a
project.

## VS Code

One click: [Install in VS Code](https://vscode.dev/redirect/mcp/install?name=api-anything&config=%7B%22type%22%3A%22stdio%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22api-anything%22%2C%22mcp%22%5D%7D).

Or from a terminal:

```sh
code --add-mcp '{"name":"api-anything","type":"stdio","command":"npx","args":["-y","api-anything","mcp"]}'
```

VS Code's `mcp.json` uses a `servers` key, not `mcpServers`:

```json
{
  "servers": {
    "api-anything": { "type": "stdio", "command": "npx", "args": ["-y", "api-anything", "mcp"] }
  }
}
```

## Claude Desktop

Open Settings, Developer, Edit Config, and add the JSON entry above to `claude_desktop_config.json`:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`
- Linux: `~/.config/Claude/claude_desktop_config.json`

Quit Claude Desktop fully and start it again. Claude Desktop starts with a minimal `PATH`, so if it
reports that `npx` is missing, use the `--print-config` entry.

## Windsurf

Windsurf's Cascade opens its config from the MCP menu ("Open MCP config file"). Add the JSON entry above
to the file it opens, then refresh the server list. Where that file lives has changed between Windsurf
and Devin builds (`~/.codeium/windsurf/mcp_config.json` on some, `~/.config/devin/mcp_config.json` on
others), so use the menu rather than a path. Windsurf's
[MCP docs](https://docs.devin.ai/windsurf/plugins/cascade/mcp) have the current location.

## Cline

In the Cline panel, open MCP Servers, then Configure, then Configure MCP Servers. That opens the settings
file. Add the entry under `mcpServers`:

```json
{
  "mcpServers": {
    "api-anything": {
      "command": "npx",
      "args": ["-y", "api-anything", "mcp"],
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

Cline's [MCP docs](https://github.com/cline/cline/blob/main/docs/mcp/mcp-overview.mdx) describe the same
file and a `cline mcp add` command.

## OpenCode 2

Pick OpenCode in `npx -y api-anything setup`, or connect just OpenCode without prompts:

```sh
npx -y api-anything setup --agents opencode --no-share
```

For a manual install, merge this [local server](https://opencode.ai/docs/mcp-servers/) into
`~/.config/opencode/opencode.jsonc` or `opencode.json` and restart OpenCode.

```json
{
  "mcp": {
    "servers": {
      "api-anything": { "type": "local", "command": ["npx", "-y", "api-anything", "mcp"] }
    }
  }
}
```

Setup uses `OPENCODE_CONFIG_DIR` for config and skills, defaulting to `$XDG_CONFIG_HOME/opencode`
or `~/.config/opencode` on all platforms. It checks both files and `OPENCODE_CONFIG` for an existing
entry. New entries go into the explicit file if set, otherwise the existing global file
(preferring JSONC), creating `opencode.jsonc` if needed. Setup leaves V1 registrations in place.
Project and managed settings can override the global entry. Use `environment` for server variables.

## Codex and Gemini CLI

```sh
codex mcp add api-anything -- npx -y api-anything mcp
gemini mcp add --scope user api-anything npx -- -y api-anything mcp
```

Gemini CLI can also install it as an extension, which adds the MCP server and the skill together:

```sh
gemini extensions install https://github.com/goodnight000/api-anything
```

## What `setup` writes

On macOS and Linux, `setup` doesn't write the plain `npx` command. npm stays running as the server's
parent for the whole session, once per agent session, and holds about as much memory as the server itself.
So the entry has a small shell command look the program up with npx, then turn into it:

```json
{
  "command": "/bin/sh",
  "args": ["-c", "aa_bin=$(cd / && \"$0\" -y -p \"$1\" -c ...); ...; exec \"$aa_bin\" \"$@\"", "npx", "api-anything", "mcp"]
}
```

- It still runs the newest release at each start, or the version `--pin` names (`api-anything@<version>`
  in place of `api-anything`).
- The client's child process is the server, so signals and the end of stdin reach it directly, and
  nothing npx prints gets into the protocol. If npx finds nothing, the last line in the client's log says
  what to run.
- npx looks from `/`, so a copy of api-anything in the project the agent has open, or an older global
  install, is not used. A project's `.npmrc` isn't read either; yours in your home folder is.
- For Cursor, Claude Desktop, VS Code and Hermes, `"npx"` is an absolute path, and `env.PATH` has node's directory.
- Flags go after `"mcp"`, as in the plain entry. An entry you change this way is yours: `setup` leaves it alone.

Run `npx -y api-anything setup` again to move an entry an older `setup` wrote to this form. It keeps your
`env`, a pin and every other field, and backs the file up first; `--dry-run` shows what would change.

Windows has no `sh`, so `setup` writes the plain `npx` command there. The commands and buttons on this page
use it too, since it is short enough to paste and works on every system.

## Other options

- `--sites goodreads,hacker-news` serves each operation of those sites as its own tool, so the agent
  skips `list_operations`. Add it to `args` after `"mcp"`. Name only the sites you use, since every tool
  is sent with each request.
- `--allow-writes` turns on writes. They are off by default.
- `API_ANYTHING_LOCAL_ONLY=1` in the entry's `"env"` sends nothing to the shared catalog, searches included. `setup --local-only` records the same choice.
- `API_ANYTHING_BROWSER` names the Chromium browser to use (`brave`, or a path), and
  `API_ANYTHING_HOME` moves the data directory. Put them under `"env"` in the entry.

Something not working? [Troubleshooting](QUICKSTART.md#troubleshooting), or
[open an issue](https://github.com/goodnight000/api-anything/issues/new/choose) with the client and
version.
