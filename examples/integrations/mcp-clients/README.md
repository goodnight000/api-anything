# MCP client configs

Copy the file for your client. All of them start the same server, `npx -y api-anything mcp`, and need Node
22.13 or newer.

| client | file | put it in |
|---|---|---|
| Claude Desktop | [claude-desktop.json](claude-desktop.json) | `claude_desktop_config.json`, from Settings, Developer, Edit Config |
| Claude Code | [claude-code.mcp.json](claude-code.mcp.json) | `.mcp.json` in a project. Or `claude mcp add --scope user api-anything -- npx -y api-anything mcp` |
| Cursor | [cursor.json](cursor.json) | `~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project |
| Windsurf | [windsurf.json](windsurf.json) | the file "Open MCP config file" opens in Cascade. See the note below |
| VS Code | [vscode.json](vscode.json) | `mcp.json`. It uses `servers`, not `mcpServers` |
| Cline | [cline.json](cline.json) | Cline's MCP settings file, under MCP Servers, Configure |
| Codex | [codex.toml](codex.toml) | `~/.codex/config.toml`. Or `codex mcp add api-anything -- npx -y api-anything mcp` |

`npx -y api-anything setup` writes these entries for you where it finds the client. [docs/CLIENTS.md](../../../docs/CLIENTS.md)
has one-click install links and the fixes for a desktop app that cannot find `npx`.

```sh
node check.mjs
```

starts the server from each file here and asks it for its tools, so a typo in a copy you edited shows up
before you open the client.

**Tested:** `check.mjs` passes for all seven files, each of which starts the server and lists its 11 tools, and
`codex.toml` parses as TOML. I did not open any of the clients, so the file locations come from each client's
own docs and from `docs/CLIENTS.md`. Windsurf's docs moved to Devin's in late 2026 and now name
`.devin/mcp_config.json` for a project and `~/.config/devin/mcp_config.json` for the user; older builds used
`~/.codeium/windsurf/mcp_config.json`. I did not confirm the Windsurf file shape in the app.
