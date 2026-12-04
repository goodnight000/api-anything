# Install API Anything (for an agent such as Cline)

API Anything is a local MCP server, CLI, and Node library. It needs Node 22.13 or newer. It needs no account or API key. Writes are off unless the user allows them.

## 1. Check Node

```sh
node --version
```

If it is missing or older than v22.13, stop and tell the user. Do not change their Node yourself.

## 2. Add the MCP server

The server is this command:

```text
npx -y api-anything mcp
```

In the Cline panel, open MCP Servers, then Configure, then Configure MCP Servers, and merge this under `mcpServers`. The same entry works in other MCP clients that use that shape.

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

If the client cannot find `npx` (a desktop app started from a menu or the Dock), run `npx -y api-anything mcp --print-config` and use the entry it prints, which names `node` and the CLI by absolute path.

Restart the client so it loads the new tools.

## 3. Check a call

```sh
npx -y api-anything call hacker-news search query=sqlite --fields title,url --max-tier 1
```

Expect `"ok": true` and `"tier": 1`, a plain HTTP call with no browser.

From the MCP tools, `list_sites` lists bundled sites, `list_operations` lists a site's operations, and `call_operation` runs one. `call_operation` takes `site`, `op`, and `args`.

## 4. Optional: setup for other agents

`npx -y api-anything setup` can connect Claude Code, Codex, Cursor, Claude Desktop, Gemini CLI, and VS Code. Name the agent with `--agents`. Ask the user before connecting anything, and before sharing learned public operations with the shared catalog (`--yes` or `--no-share`). Hermes is an always-on gateway: connect it only if the user asks for it by name. Full agent instructions are in [INSTALL.md](INSTALL.md).

## Notes

- No environment variables are required. `API_ANYTHING_HOME` moves the data directory (default `~/.api-anything`). `API_ANYTHING_LOCAL_ONLY=1` sends nothing to the shared catalog. `API_ANYTHING_BROWSER` names the Chromium browser used to learn a site.
- `--allow-writes` turns on writes. They are off by default, and no write operation is bundled.
- Timeouts and troubleshooting: [docs/QUICKSTART.md](docs/QUICKSTART.md#client-timeouts). Client config files: [docs/CLIENTS.md](docs/CLIENTS.md).
