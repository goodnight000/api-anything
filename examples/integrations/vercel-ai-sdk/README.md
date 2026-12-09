# Vercel AI SDK

```sh
npm install ai @ai-sdk/mcp @ai-sdk/anthropic
ANTHROPIC_API_KEY=... node agent.mjs "Top Hacker News stories about sqlite"
node agent.mjs --check
```

`createMCPClient` starts `npx -y api-anything mcp --sites hacker-news`, and `mcp.tools()` hands the tools to
`generateText`. The model may take more than one step, for example look something up and then call `get_job` for a slow
call, so the script sets `stopWhen: isStepCount(10)`.

This is the variant with a tool per operation. [`examples/vercel-ai-sdk.mjs`](../../vercel-ai-sdk.mjs) uses
the general tools instead.

**Tested:** `--check` lists 18 tools and runs `hacker-news__search`: `ok=true tier=1`. With a made-up key the
call fails at Anthropic with an API error. Not tested with a real key.
