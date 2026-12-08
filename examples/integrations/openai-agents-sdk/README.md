# OpenAI Agents SDK (Python)

```sh
pip install openai-agents "git+https://github.com/goodnight000/api-anything#subdirectory=python"
OPENAI_API_KEY=... python agent.py "Top Hacker News stories about sqlite"
python agent.py --check
```

`Client.start()` runs `api-anything serve` for you, which needs Node 22.13 or newer on `PATH`, and stops it when
the block ends. `openai_agents.tools(client, ["hacker-news"])` returns one `FunctionTool` per operation, named
`<site>__<op>`. The Python client is not on PyPI yet, which is why the install line points at this repo.

For the same agent over MCP instead of HTTP, see [`examples/openai-agents.py`](../../openai-agents.py).

**Tested:** `--check` returns `ok=True tier=1` from `hacker-news__search`. Tier 1 is plain HTTP, with no browser.
With a made-up key the agent starts and OpenAI answers 401. Not tested with a real key.
