# LlamaIndex

```sh
pip install llama-index-core llama-index-tools-mcp llama-index-llms-openai
OPENAI_API_KEY=... python agent.py "Top Hacker News stories about sqlite"
python agent.py --check
```

`McpToolSpec` turns the server's tools into LlamaIndex tools and `FunctionAgent` uses them. Any LlamaIndex LLM
that supports tool calling works in place of OpenAI.

I first wrote this with `llama-index-llms-anthropic` 0.13.1 and it failed on December 8, 2026: it passes
`temperature` to the Anthropic client, and `anthropic` 2.18.0 rejects that argument. That is between those two
packages, not api-anything, and the OpenAI LLM avoids it.

**Tested:** `--check` lists 18 tools and runs `hacker-news__search`: `ok=True tier=1`. With a made-up key,
OpenAI answers 401 through `FunctionAgent`. Not tested with a real key.
