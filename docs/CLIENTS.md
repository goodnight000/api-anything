# Client configs

The MCP server is one command: `npx -y api-anything mcp`. `npx -y api-anything setup` writes the entry
for the clients it finds (see [QUICKSTART.md](QUICKSTART.md#setup)). This page is for adding it by
hand, or to a client `setup` doesn't cover. Every client below needs Node 22.13 or newer.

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

It prints a Cursor/Claude Desktop JSON entry, plus add commands for Claude Code, Codex, Gemini CLI and
VS Code. The JSON entry works as is for the clients below that use `mcpServers`.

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

## Codex and Gemini CLI

```sh
codex mcp add api-anything -- npx -y api-anything mcp
gemini mcp add --scope user api-anything npx -- -y api-anything mcp
```

Gemini CLI can also install it as an extension, which adds the MCP server and the skill together:

```sh
gemini extensions install https://github.com/goodnight000/api-anything
```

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
