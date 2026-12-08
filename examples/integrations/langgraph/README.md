# LangChain and LangGraph (Python)

Two scripts. `agent.py` uses the Python client, `agent_mcp.py` uses MCP.

```sh
pip install langchain langchain-anthropic "git+https://github.com/goodnight000/api-anything#subdirectory=python"
ANTHROPIC_API_KEY=... python agent.py "Top Hacker News stories about sqlite"
python agent.py --check

pip install langchain langchain-anthropic langchain-mcp-adapters
ANTHROPIC_API_KEY=... python agent_mcp.py "What is on the front page of Hacker News?"
python agent_mcp.py --check
```

`agent.py` gives the model one `StructuredTool` per operation of the sites you name. `agent_mcp.py` gives it
the server's eleven general tools (`find_sites`, `call_operation`, `get_job`, and so on). The first is fewer
steps for a site you know; the second reaches every site. Any LangChain chat model that supports tool calling
works: set `MODEL` to `provider:name`.

LangChain.js over MCP is [`examples/langchain.mjs`](../../langchain.mjs).

**Tested:** `agent.py --check` runs a call through a LangGraph `ToolNode` and gets `ok=True tier=1`.
`agent_mcp.py --check` lists the 11 tools and runs `find_sites`. I also ran `create_agent` with a scripted
stand-in model that asked for `hacker-news__search`: the tool ran and the answer came back. With a made-up
key, Anthropic answers 401. Not tested with a real key.
