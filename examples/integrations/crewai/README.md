# CrewAI

```sh
pip install "crewai[anthropic]" "crewai-tools[mcp]"
ANTHROPIC_API_KEY=... python agent.py "Top Hacker News stories about sqlite"
python agent.py --check
```

`MCPServerAdapter` starts the server and gives the agent its tools. CrewAI renames them in snake case, so
`hacker-news__search` becomes `hacker_news_search`. `connect_timeout=120` leaves room for the first `npx`
download.

**Tested:** `--check` lists 18 tools and runs `hacker_news_search`: `ok=true tier=1`. With a made-up key, a
`Crew` run reaches Anthropic and gets 401. Not tested with a real key.
