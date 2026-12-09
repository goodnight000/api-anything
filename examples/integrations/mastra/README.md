# Mastra

```sh
npm install @mastra/core @mastra/mcp
ANTHROPIC_API_KEY=... node agent.mjs "Top Hacker News stories about sqlite"
node agent.mjs --check
```

Mastra's `MCPClient` starts the server and `listTools()` returns its tools, each prefixed with the server's
name (`api-anything_hacker-news__search`). Pass them to an `Agent` as `tools`. `model` is a
`provider/model` string, so set `MODEL` to use another one.

Needs Node 22.13 or newer on `PATH`, for api-anything itself.

**Tested:** `--check` lists 18 tools and runs `api-anything_hacker-news__search`: `ok=true tier=1`. With a
made-up key, Anthropic answers 401 through Mastra. Not tested with a real key.
