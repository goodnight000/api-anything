// Starts the server each config in this folder describes and asks it for its tools.
//
//   node check.mjs
//
// It checks that every file parses, that the entry has the shape that client documents, and that the
// command and args in it start a real MCP server over stdio and answer tools/list. It does not open any
// client. Needs Node 22.13+ and no key. The first run downloads the package, so allow a minute.
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));

function entryOf(file) {
  const text = readFileSync(join(dir, file), "utf8");
  if (file.endsWith(".toml")) {
    const body = text.split(/^\[mcp_servers\.api-anything\]\s*$/m)[1];
    if (!body) throw new Error("no [mcp_servers.api-anything] table");
    const command = JSON.parse(/^command\s*=\s*(.+)$/m.exec(body)[1]);
    const args = JSON.parse(/^args\s*=\s*(.+)$/m.exec(body)[1]);
    return { command, args };
  }
  const json = JSON.parse(text);
  // VS Code's mcp.json says "servers"; the rest say "mcpServers"
  const entry = (json.mcpServers ?? json.servers)?.["api-anything"];
  if (!entry) throw new Error('no "api-anything" entry under mcpServers or servers');
  return entry;
}

function listTools({ command, args }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("no answer in 90 s"));
    }, 90_000);
    let buf = "";
    const send = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
    child.on("error", reject);
    child.stdout.on("data", (d) => {
      buf += d;
      for (const line of buf.split("\n").slice(0, -1)) {
        const msg = JSON.parse(line);
        if (msg.id === 1) {
          send({ method: "notifications/initialized" });
          send({ id: 2, method: "tools/list" });
        } else if (msg.id === 2) {
          clearTimeout(timer);
          child.kill();
          resolve(msg.result.tools.map((t) => t.name));
        }
      }
      buf = buf.slice(buf.lastIndexOf("\n") + 1);
    });
    send({
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "config-check", version: "1" } },
    });
  });
}

let failed = 0;
for (const file of readdirSync(dir)
  .filter((f) => /\.(json|toml)$/.test(f))
  .sort()) {
  try {
    const tools = await listTools(entryOf(file));
    console.log(`ok    ${file}: ${tools.length} tools (${tools.slice(0, 3).join(", ")}, ...)`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${file}: ${err.message}`);
  }
}
process.exit(failed ? 1 : 0);
