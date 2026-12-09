# Agent framework examples

One small script per framework, each giving an agent API Anything's tools. Every folder has a README
with the install line, and every script takes a question as its arguments and a `--check` flag.

`--check` needs no model and no API key. It starts the server, builds the framework's own tool objects,
and runs one real call, `hacker-news search query=sqlite`, through them, then prints whether it came back
`ok`. It proves the wiring. It does not prove that a particular model picks the right tool.

| framework | folder | how it connects | needs a key to answer a question |
|---|---|---|---|
| OpenAI Agents SDK (Python) | [openai-agents-sdk](openai-agents-sdk) | Python client, one tool per operation | `OPENAI_API_KEY` |
| LangChain and LangGraph (Python) | [langgraph](langgraph) | Python client, or MCP with langchain-mcp-adapters | `ANTHROPIC_API_KEY`, or any tool-calling chat model |
| Vercel AI SDK | [vercel-ai-sdk](vercel-ai-sdk) | MCP over stdio | `ANTHROPIC_API_KEY` |
| Mastra | [mastra](mastra) | MCP over stdio | `ANTHROPIC_API_KEY` |
| CrewAI | [crewai](crewai) | MCP over stdio | `ANTHROPIC_API_KEY` |
| LlamaIndex | [llamaindex](llamaindex) | MCP over stdio | `OPENAI_API_KEY` |
| Pydantic AI | [pydantic-ai](pydantic-ai) | MCP over stdio | `ANTHROPIC_API_KEY` |
| Claude Desktop, Claude Code, Cursor, Windsurf, VS Code, Cline, Codex | [mcp-clients](mcp-clients) | config files to copy | none |

LangChain.js, the plain MCP SDK and a second OpenAI Agents SDK script are in [`examples/`](..), and
[docs/INTEGRATIONS.md](../../docs/INTEGRATIONS.md) has the details that apply to all of them: timeouts, the
first `npx` download, and what a `pending` result means.

## What was run

Each `--check` was run on December 8, 2026 on Linux with Node 24 and Python 3.13, against api-anything 0.6.1
from npm, with the framework versions named at the top of its script. Each script was also started with a
made-up API key to confirm the agent builds and reaches the model provider, which answers 401. No script was run end to end with a real model key.

## Notes

- Run the scripts from a folder that is not a checkout of this repo. Inside a checkout, `npx api-anything`
  resolves to the checkout's own binary, which needs `npm run build` first.
- `--sites hacker-news` gives each operation of that site its own tool beside the general ones. Name only the
  sites you need, because every tool is sent to the model with each request. Drop the flag and the
  agent uses `find_sites`, `list_operations` and `call_operation` instead, which reaches every site in the catalog.
- The server reads only. Writes need `mcp --allow-writes`, and none of these examples turn that on.
