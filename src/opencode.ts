import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { applyEdits, modify, type Node, type ParseError, parseTree } from "jsonc-parser";
import type { Entry } from "./setup.js";

export const openCodeHome = () =>
  resolve(
    process.env.OPENCODE_CONFIG_DIR || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode"),
  );

export function openCodeFiles() {
  const dir = openCodeHome();
  const files = [join(dir, "opencode.json"), join(dir, "opencode.jsonc")];
  if (process.env.OPENCODE_CONFIG) {
    const explicit = resolve(process.env.OPENCODE_CONFIG);
    return [...files.filter((file) => file !== explicit), explicit];
  }
  return files;
}

const path = ["mcp", "servers", "api-anything"];

function inspect(file: string, text: string): { file: string; text: string; entry?: Partial<Entry> } {
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { allowTrailingComma: true });
  const invalid = () =>
    new Error(`${file}: invalid or ambiguous OpenCode configuration; check the JSONC and mcp.servers`);
  if (errors.length || root?.type !== "object") throw invalid();
  function child(parent: Node | undefined, key: string) {
    if (!parent) return;
    if (parent.type !== "object") throw invalid();
    const matches = parent.children?.filter((p) => p.children?.[0]?.value === key) ?? [];
    if (matches.length > 1) throw invalid();
    return matches[0]?.children?.[1];
  }
  const mcp = child(root, "mcp");
  const servers = child(mcp, "servers");
  // A V1 server named "servers" occupies the very key V2 uses for its map.
  if (child(servers, "type")?.type === "string") throw invalid();
  const server = child(servers, "api-anything");
  const legacy = child(mcp, "api-anything");
  if (legacy && server) throw invalid();
  if (!server && !legacy) return { file, text };
  // Never return the user's command or environment in a kept entry.
  const custom = { file, text, entry: {} };
  if (
    legacy ||
    server?.type !== "object" ||
    child(server, "type")?.value !== "local" ||
    child(server, "disabled")?.value === true
  )
    return custom;
  const command = child(server, "command");
  if (command?.type !== "array" || command.children?.some((n) => n.type !== "string")) return custom;
  const [program, ...args] = command.children?.map((n) => n.value as string) ?? [];
  return { file, text, entry: { command: program, args } };
}

/** OpenCode merges both global files, then the explicit file. Update an existing registration in place. */
export function openCodeConfig() {
  const files = openCodeFiles();
  const configs = files.filter(existsSync).map((file) => inspect(file, readFileSync(file, "utf8")));
  const registered = configs.filter((c) => c.entry);
  if (registered.length > 1)
    throw new Error("Multiple OpenCode files register api-anything; keep just one before running setup");
  const inline = process.env.OPENCODE_CONFIG_CONTENT;
  if (inline && inspect("OPENCODE_CONFIG_CONTENT", inline).entry)
    throw new Error("OPENCODE_CONFIG_CONTENT already defines api-anything; check it before running setup");
  if (registered.length) return registered[0]!;
  const last = configs.at(-1);
  if (last && (!process.env.OPENCODE_CONFIG || last.file === files.at(-1))) return last;
  return inspect(files.at(-1)!, "{}\n");
}

export function openCodeEdit(text: string, run: Entry, current?: Partial<Entry>) {
  const command = [run.command, ...run.args];
  if (!current) {
    const formattingOptions = { tabSize: 2, insertSpaces: true };
    return applyEdits(text, modify(text, path, { type: "local", command }, { formattingOptions }));
  }
  // Edit individual words so even comments inside the command survive a pin change.
  const before = [current.command, ...(current.args ?? [])];
  for (const [i, word] of command.entries()) {
    if (word !== before[i]) text = applyEdits(text, modify(text, [...path, "command", i], word, {}));
  }
  for (let i = before.length - 1; i >= command.length; i--)
    text = applyEdits(text, modify(text, [...path, "command", i], undefined, {}));
  return text;
}
