# Pydantic AI

```sh
pip install "pydantic-ai-slim[mcp,anthropic]"
ANTHROPIC_API_KEY=... python agent.py "Top Hacker News stories about sqlite"
python agent.py --check
```

`MCPToolset` takes the same `mcpServers` JSON the desktop clients use. Pydantic AI 2 replaced
`MCPServerStdio` with it, so an older Pydantic AI needs `MCPServerStdio` instead.

**Tested:** `--check` runs the whole agent loop with Pydantic AI's `TestModel`, which calls
`hacker-news__search` and reads the result: `ok=True tier=1`. With a made-up key, Anthropic answers 401.
Not tested with a real key.
