# The same agent over MCP instead of the Python client: langchain-mcp-adapters starts
# `npx -y api-anything mcp` and the agent gets the server's tools (find_sites, call_operation, ...).
#
#   pip install langchain langchain-anthropic langchain-mcp-adapters
#   ANTHROPIC_API_KEY=... python agent_mcp.py "What is on the front page of Hacker News?"
#   python agent_mcp.py --check    # no model, no key: lists the tools, runs find_sites
#
# Needs Node 22.13+ on PATH. Written against langchain-mcp-adapters 0.3 (December 2026).
import asyncio
import os
import sys

from langchain.agents import create_agent
from langchain_mcp_adapters.client import MultiServerMCPClient

PROMPT = (
    "You answer questions about websites with the api-anything tools. Call find_sites first, then "
    "call_operation. If nothing is shared for the site, call learn_site. If a result has class "
    '"pending", call get_job with its job instead of calling the tool again.'
)


async def main(argv: list) -> int:
    client = MultiServerMCPClient(
        {"api-anything": {"transport": "stdio", "command": "npx", "args": ["-y", "api-anything", "mcp"]}}
    )
    tools = await client.get_tools()
    if argv[:1] == ["--check"]:
        print(f"{len(tools)} tools:", ", ".join(t.name for t in tools))
        find = next(t for t in tools if t.name == "find_sites")
        print("find_sites ->", str(await find.ainvoke({"query": "hacker news"}))[:300])
        return 0
    agent = create_agent(os.environ.get("MODEL", "anthropic:claude-sonnet-4-5"), tools=tools, system_prompt=PROMPT)
    question = " ".join(argv) or "What is on the front page of Hacker News?"
    reply = await agent.ainvoke({"messages": [{"role": "user", "content": question}]})
    print(reply["messages"][-1].content)
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1:])))
