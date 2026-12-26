/**
 * setup against a temp HOME: each agent's config, backups, idempotence, --dry-run, the non-TTY flags,
 * other entries never touched, and the agents' own CLIs (fakes on PATH) preferred when they exist.
 */
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadSettings, QUESTION, saveSettings, settingsFile, VERIFY_QUESTION } from "../src/identity.js";
import {
  configPins,
  detect,
  guiServer,
  launch,
  paths,
  pickAgents,
  SERVER,
  serverEntry,
  setup,
  summary,
} from "../src/setup.js";
import { VERSION } from "../src/version.js";
import { cliProcess, cli as runCli } from "./fixture/cli-run.js";
import { homeEnv, removeDir, useHome } from "./fixture/home.js";

/** What setup writes for an agent that starts from the shell. */
const SHELL = launch(SERVER);
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SKILL = readFileSync(join(ROOT, "skills", "api-anything", "SKILL.md"), "utf8");
/** A whole copy of the skill folder at `dir`: its SKILL.md and the references it points at. */
const skillAt = (dir: string) => {
  assert.equal(read(join(dir, "SKILL.md")), SKILL, dir);
  assert.ok(existsSync(join(dir, "references", "writes.md")), `${dir} has its references`);
};
const win = process.platform === "win32";
const saved = { ...process.env };
let home: string;
let bin: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "aa-setup-"));
  bin = join(home, "bin");
  mkdirSync(bin);
  useHome(home);
  process.env.PATH = bin;
  // setup names a command with the case PATHEXT gives its ending
  if (win) process.env.PATHEXT = ".exe;.cmd";
  process.env.API_ANYTHING_HOME = join(home, ".api-anything");
  for (const name of [
    "CODEX_HOME",
    "HERMES_HOME",
    "APPDATA",
    "XDG_CONFIG_HOME",
    "OPENCODE_CONFIG",
    "OPENCODE_CONFIG_DIR",
    "OPENCODE_CONFIG_CONTENT",
  ])
    delete process.env[name];
});
afterEach(() => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
  removeDir(home);
});

const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const read = (file: string) => readFileSync(file, "utf8");
const json = (file: string) => JSON.parse(read(file));

/** Every agent's config with someone else's entries in it. */
function seed() {
  write(paths.claudeJson(), JSON.stringify({ numStartups: 3, mcpServers: { other: { command: "other-mcp" } } }));
  write(paths.cursorJson(), JSON.stringify({ mcpServers: { cursorThing: { command: "x", args: ["y"] } } }, null, 2));
  write(paths.desktopJson(), JSON.stringify({ mcpServers: { fs: { command: "fs-mcp" } }, theme: "dark" }));
  write(paths.codexToml(), 'model = "o3"\n\n[mcp_servers.context7]\ncommand = "npx"\nargs = ["-y", "context7"]\n');
  write(paths.geminiJson(), JSON.stringify({ theme: "GitHub", mcpServers: { gh: { command: "gh-mcp" } } }));
  write(paths.vscodeJson(), JSON.stringify({ servers: { fetch: { type: "stdio", command: "uvx" } }, inputs: [] }));
  // the plain 2-space block form setup may edit
  write(
    paths.hermesYaml(),
    'model: "other"\nmcp_servers:\n  filesystem:\n    command: npx\n    args: ["-y", "fs", "/home"]\n',
  );
  return {
    claude: read(paths.claudeJson()),
    cursor: read(paths.cursorJson()),
    desktop: read(paths.desktopJson()),
    codex: read(paths.codexToml()),
    gemini: read(paths.geminiJson()),
    vscode: read(paths.vscodeJson()),
    hermes: read(paths.hermesYaml()),
  };
}

const ALL = ["claude-code", "codex", "cursor", "claude-desktop", "hermes", "gemini", "vscode"] as const;

/** The file a command is: node is a program, and npm installs the others as .cmd files on Windows. */
const exe = (name: string) => (win ? `${name}.${name === "node" ? "exe" : "cmd"}` : name);
/** An executable named `name` in the test's PATH: its path. */
function fakeExe(name: string): string {
  const file = join(bin, exe(name));
  writeFileSync(file, "#!/bin/sh\n");
  chmodSync(file, 0o755);
  return file;
}
/** The PATH a GUI app's entry gets, for the folder node is in. */
const guiPath = (dir: string) => (win ? dir : `${dir}:/usr/bin:/bin`);

/** For what needs a shell, which the entry setup writes on macOS and Linux only runs in. */
const posix = { skip: win && "setup writes no sh entry on Windows, which has no sh" };
/** For the fake agent CLIs, which are scripts. */
const scripts = { skip: win && "setup starts an agent's CLI without a shell, and Windows starts no script that way" };

test("GUI apps get npx by absolute path (from PATH, else beside the running node) with node on PATH; shell agents keep bare npx", async () => {
  const npx = fakeExe("npx"); // without node beside it, node's own directory goes on PATH
  assert.deepEqual(guiServer(), {
    command: npx,
    args: SERVER.args,
    env: { PATH: guiPath(dirname(process.execPath)) },
  });
  rmSync(npx);
  const beside = join(dirname(process.execPath), exe("npx"));
  if (existsSync(beside)) assert.equal(guiServer().command, beside);
  write(paths.cursorJson(), "{}");
  write(paths.claudeJson(), "{}");
  await setup({ agents: ["cursor", "claude-code"], share: false });
  assert.deepEqual(json(paths.cursorJson()).mcpServers["api-anything"], launch(guiServer()));
  assert.deepEqual(json(paths.claudeJson()).mcpServers["api-anything"], SHELL);
  // an entry already there in the present form, one with a bare npx included, is kept
  write(paths.desktopJson(), JSON.stringify({ mcpServers: { "api-anything": SHELL } }));
  const r = await setup({ agents: ["claude-desktop"], share: false });
  assert.equal(r.agents[0]!.mcp, "kept");
  assert.deepEqual(json(paths.desktopJson()).mcpServers["api-anything"], SHELL);
});

test("setup adds the server to each agent's config, keeps every other entry, and backs each file up", async () => {
  const before = seed();
  const npx = fakeExe("npx");
  fakeExe("node");
  const r = await setup({ agents: [...ALL], share: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(
    r.agents.map((a) => [a.agent, a.mcp, a.via]),
    ALL.map((a) => [a, "added", "file"]),
  );

  const claude = json(paths.claudeJson());
  assert.equal(claude.numStartups, 3);
  assert.deepEqual(claude.mcpServers, { other: { command: "other-mcp" }, "api-anything": SHELL });
  // GUI apps start with a minimal PATH: the npx on PATH, by its absolute path, with node's directory
  const gui = launch({ command: npx, args: SERVER.args, env: { PATH: guiPath(bin) } });
  assert.deepEqual(win ? [gui.command, ...gui.args] : gui.args.slice(2), [
    npx,
    ...(win ? ["-y"] : []),
    "api-anything",
    "mcp",
  ]);
  assert.deepEqual(json(paths.cursorJson()).mcpServers.cursorThing, { command: "x", args: ["y"] });
  assert.deepEqual(json(paths.cursorJson()).mcpServers["api-anything"], gui);
  assert.equal(json(paths.desktopJson()).theme, "dark");
  assert.deepEqual(json(paths.desktopJson()).mcpServers["api-anything"], gui);
  const toml = read(paths.codexToml());
  assert.ok(toml.startsWith(before.codex), "the old config.toml is kept as it was");
  const tomlArgs = SHELL.args.map((a) => JSON.stringify(a)).join(", ");
  assert.ok(toml.endsWith(`[mcp_servers.api-anything]\ncommand = "${SHELL.command}"\nargs = [${tomlArgs}]\n`), toml);
  const yaml = read(paths.hermesYaml());
  assert.ok(yaml.startsWith(before.hermes), "the old config.yaml is kept as it was");
  assert.ok(
    yaml.endsWith(
      `  api-anything:\n    enabled: true\n    command: ${JSON.stringify(gui.command)}\n    args: ${JSON.stringify(gui.args)}\n    env:\n      PATH: ${JSON.stringify(guiPath(bin))}\n`,
    ),
    yaml,
  );

  assert.equal(read(`${paths.claudeJson()}.bak-api-anything`), before.claude);
  assert.equal(read(`${paths.cursorJson()}.bak-api-anything`), before.cursor);
  assert.equal(read(`${paths.desktopJson()}.bak-api-anything`), before.desktop);
  assert.equal(read(`${paths.codexToml()}.bak-api-anything`), before.codex);
  // Gemini CLI starts from the shell; VS Code is a GUI app, and keeps its servers under `servers`
  const gemini = json(paths.geminiJson());
  assert.equal(gemini.theme, "GitHub");
  assert.deepEqual(gemini.mcpServers, { gh: { command: "gh-mcp" }, "api-anything": SHELL });
  const vscode = json(paths.vscodeJson());
  assert.deepEqual(vscode.inputs, []);
  assert.deepEqual(vscode.servers, {
    fetch: { type: "stdio", command: "uvx" },
    "api-anything": { type: "stdio", ...gui },
  });
  assert.equal(read(`${paths.geminiJson()}.bak-api-anything`), before.gemini);
  assert.equal(read(`${paths.vscodeJson()}.bak-api-anything`), before.vscode);
  assert.equal(read(`${paths.hermesYaml()}.bak-api-anything`), before.hermes);

  skillAt(paths.claudeSkill());
  skillAt(paths.agentsSkill());
  skillAt(paths.hermesSkill());
  // Codex, Cursor, Gemini CLI and VS Code share ~/.agents/skills; Hermes takes its own; Claude Desktop by upload
  assert.deepEqual(
    r.agents.map((a) => a.skill),
    ["installed", "installed", "unchanged", undefined, "installed", "unchanged", "unchanged"],
  );
  assert.equal(loadSettings().share, true);
  assert.ok(existsSync(join(home, ".api-anything", "key.json")));
  assert.equal("created" in r.key && r.key.created, true);
});

test("setup run again changes nothing", async () => {
  seed();
  await setup({ agents: [...ALL], share: true });
  const files = [
    paths.claudeJson(),
    paths.cursorJson(),
    paths.desktopJson(),
    paths.codexToml(),
    paths.hermesYaml(),
    paths.geminiJson(),
    paths.vscodeJson(),
    join(paths.claudeSkill(), "SKILL.md"),
    join(paths.claudeSkill(), ".api-anything.json"),
    join(paths.hermesSkill(), "SKILL.md"),
  ];
  const after1 = files.map(read);
  const askedAt = loadSettings().askedAt;
  const r = await setup({ agents: [...ALL] });
  assert.deepEqual(
    r.agents.map((a) => a.mcp),
    ALL.map(() => "unchanged"),
  );
  assert.deepEqual(
    r.agents.map((a) => a.skill),
    ["unchanged", "unchanged", "unchanged", undefined, "unchanged", "unchanged", "unchanged"],
  );
  assert.deepEqual(files.map(read), after1);
  assert.equal("created" in r.key && r.key.created, false);
  assert.deepEqual([r.share, loadSettings().askedAt], [true, askedAt], "the earlier answer stands");
});

test("an npx entry that names a tag or a range is the user's choice, with --pin too", async () => {
  seed();
  for (const pkg of ["api-anything@next", "api-anything@latest", "api-anything@0.8"]) {
    const mine = { command: "npx", args: ["-y", pkg, "mcp"] };
    for (const pin of [false, true]) {
      write(paths.cursorJson(), JSON.stringify({ mcpServers: { "api-anything": mine } }));
      const r = await setup({ agents: ["cursor"], share: false, pin });
      assert.equal(r.agents[0]!.mcp, "kept", `${pkg}, pin ${pin}`);
      assert.deepEqual(JSON.parse(read(paths.cursorJson())).mcpServers["api-anything"], mine);
    }
  }
});

test("an api-anything entry that is already there, set up another way, is left as it is", async () => {
  const mine = { command: "api-anything", args: ["mcp", "--allow-writes"] };
  write(paths.cursorJson(), JSON.stringify({ mcpServers: { "api-anything": mine } }));
  write(paths.codexToml(), '[mcp_servers."api-anything"]\ncommand = "api-anything"\nargs = ["mcp"]\n');
  write(
    paths.hermesYaml(),
    'mcp_servers:\n  api-anything:\n    enabled: true\n    command: "api-anything"\n    args: ["mcp", "--allow-writes"]\n',
  );
  const before = [read(paths.cursorJson()), read(paths.codexToml()), read(paths.hermesYaml())];
  const r = await setup({ agents: ["cursor", "codex", "hermes"], share: false });
  assert.deepEqual(
    r.agents.map((a) => [a.agent, a.mcp]),
    [
      ["cursor", "kept"],
      ["codex", "kept"],
      ["hermes", "kept"],
    ],
  );
  assert.deepEqual(r.agents[0]!.entry, mine);
  assert.deepEqual([read(paths.cursorJson()), read(paths.codexToml()), read(paths.hermesYaml())], before);
  assert.equal(existsSync(`${paths.cursorJson()}.bak-api-anything`), false);
  assert.equal(existsSync(`${paths.hermesYaml()}.bak-api-anything`), false);
});

test("an old copy of the skill is backed up under ~/.api-anything, then replaced whole", async () => {
  write(join(paths.claudeSkill(), "SKILL.md"), "old skill");
  write(join(paths.claudeSkill(), "notes.md"), "a file the package no longer ships");
  write(paths.claudeJson(), JSON.stringify({ mcpServers: { "api-anything": SERVER } }));
  const r = await setup({ agents: ["claude-code"], share: false });
  assert.equal(r.agents[0]!.skill, "updated");
  skillAt(paths.claudeSkill());
  assert.equal(existsSync(join(paths.claudeSkill(), "notes.md")), false);
  // not beside the copy: an agent walking its skills folder would load a backup as a second skill
  const saved = r.agents[0]!.skillBackup!;
  assert.ok(saved.startsWith(join(home, ".api-anything")), saved);
  assert.equal(read(join(saved, "SKILL.md")), "old skill");
  assert.equal(read(join(saved, "notes.md")), "a file the package no longer ships");
  assert.deepEqual(json(join(home, ".api-anything", "skills.json")).dirs, [paths.claudeSkill()]);
});

test("a config that can't be edited still leaves the skill installed", async () => {
  write(paths.vscodeJson(), '{\n  // my servers\n  "servers": {}\n}\n');
  const r = await setup({ agents: ["vscode"], share: false });
  assert.equal(r.agents[0]!.mcp, "failed");
  assert.equal(r.agents[0]!.skill, "installed");
  skillAt(paths.agentsSkill());
  assert.equal(read(paths.vscodeJson()), '{\n  // my servers\n  "servers": {}\n}\n');
});

test("an agent config that is not JSON is named in the error, never quoted: it can hold other servers' tokens", async () => {
  write(paths.cursorJson(), '{"t":SECRETX}');
  const r = await setup({ agents: ["cursor"] });
  assert.equal(r.agents[0]!.mcp, "failed");
  assert.equal(r.agents[0]!.error, `${paths.cursorJson()} is not valid JSON: fix it, then run setup again`);
  assert.equal(read(paths.cursorJson()), '{"t":SECRETX}');
});

test("--dry-run says what would change and changes nothing", async () => {
  const before = seed();
  const r = await setup({ agents: [...ALL], dryRun: true, share: true });
  assert.equal(r.dryRun, true);
  assert.deepEqual(
    r.agents.map((a) => [a.mcp, a.skill]),
    [
      ["would add", "would install"],
      ["would add", "would install"],
      ["would add", "would install"],
      ["would add", undefined],
      ["would add", "would install"],
      ["would add", "would install"],
      ["would add", "would install"],
    ],
  );
  assert.deepEqual(
    [
      read(paths.claudeJson()),
      read(paths.cursorJson()),
      read(paths.desktopJson()),
      read(paths.codexToml()),
      read(paths.hermesYaml()),
      read(paths.geminiJson()),
      read(paths.vscodeJson()),
    ],
    [before.claude, before.cursor, before.desktop, before.codex, before.hermes, before.gemini, before.vscode],
  );
  for (const f of [paths.claudeSkill(), paths.agentsSkill(), `${paths.claudeJson()}.bak-api-anything`])
    assert.equal(existsSync(f), false, f);
  assert.equal(existsSync(join(home, ".api-anything")), false, "no key, no settings");
  assert.deepEqual(r.key, { file: join(home, ".api-anything", "key.json"), wouldCreate: true });
});

/** A fake agent CLI: logs its argv, and adds the entry it was given where, and as, the real one would. */
function fakeCli(name: "claude" | "codex" | "gemini" | "code") {
  const json = (file: string, key: string, entry: string) =>
    `const f=${JSON.stringify(file)};fs.mkdirSync(path.dirname(f),{recursive:true});const c=fs.existsSync(f)?JSON.parse(fs.readFileSync(f,"utf8").replace(/^\\s*\\/\\/.*$/gm,"")):{};c.${key}={...c.${key},"api-anything":${entry}};fs.writeFileSync(f,JSON.stringify(c));`;
  const add = {
    claude: json(paths.claudeJson(), "mcpServers", `{type:"stdio",command:given[0],args:given.slice(1),env:{}}`),
    codex: `const f=path.join(process.env.HOME,".codex","config.toml");fs.mkdirSync(path.dirname(f),{recursive:true});const str=(s)=>s.includes('"')?"'"+s+"'":JSON.stringify(s);fs.appendFileSync(f,"[mcp_servers.api-anything]\\ncommand = "+str(given[0])+"\\nargs = ["+given.slice(1).map(str).join(", ")+"]\\n");`,
    gemini: json(paths.geminiJson(), "mcpServers", `{command:process.argv[7],args:given}`),
    code: json(paths.vscodeJson(), "servers", `JSON.parse(process.argv[3])`),
  }[name];
  const file = join(bin, name);
  writeFileSync(
    file,
    `#!${process.execPath}\nconst fs=require("fs"),path=require("path");fs.appendFileSync(path.join(process.env.HOME,"cli.log"),JSON.stringify(process.argv.slice(1).map((a,i)=>i?a:path.basename(a)))+"\\n");const given=process.argv.slice(process.argv.indexOf("--")+1);${add}\n`,
  );
  chmodSync(file, 0o755);
}
const cliLog = () =>
  existsSync(join(home, "cli.log"))
    ? read(join(home, "cli.log"))
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
    : [];

test(
  "the agents' own CLIs add the server when they are installed, and are not run again once it is there",
  scripts,
  async () => {
    fakeCli("claude");
    fakeCli("codex");
    write(paths.claudeJson(), JSON.stringify({ other: true }));
    assert.deepEqual(detect(), ["claude-code", "codex"]);
    const r = await setup({ agents: ["all"], share: false });
    assert.deepEqual(
      r.agents.map((a) => [a.agent, a.mcp, a.via]),
      [
        ["claude-code", "added", "cli"],
        ["codex", "added", "cli"],
      ],
    );
    assert.deepEqual(cliLog(), [
      ["claude", "mcp", "add", "--scope", "user", "api-anything", "--", SHELL.command, ...SHELL.args],
      ["codex", "mcp", "add", "api-anything", "--", SHELL.command, ...SHELL.args],
    ]);
    assert.equal(read(`${paths.claudeJson()}.bak-api-anything`), JSON.stringify({ other: true }));
    const again = await setup({ agents: ["all"], share: false });
    assert.deepEqual(
      again.agents.map((a) => a.mcp),
      ["unchanged", "unchanged"],
    );
    assert.equal(cliLog().length, 2);
  },
);

test(
  "Gemini CLI and VS Code: their own CLIs add the server, and a config with comments is read as text",
  scripts,
  async () => {
    fakeCli("gemini");
    fakeCli("code");
    fakeExe("npx");
    fakeExe("node");
    assert.deepEqual(detect(), ["gemini", "vscode"]);
    const r = await setup({ agents: ["all"], share: false });
    assert.deepEqual(
      r.agents.map((a) => [a.agent, a.mcp, a.via, a.skill]),
      [
        ["gemini", "added", "cli", "installed"],
        ["vscode", "added", "cli", "unchanged"],
      ],
    );
    const gui = { type: "stdio", ...launch(guiServer()) };
    assert.deepEqual(cliLog(), [
      ["gemini", "mcp", "add", "--scope", "user", "api-anything", SHELL.command, "--", ...SHELL.args],
      ["code", "--add-mcp", JSON.stringify({ name: "api-anything", ...gui })],
    ]);
    const again = await setup({ agents: ["all"], share: false });
    assert.deepEqual(
      again.agents.map((a) => a.mcp),
      ["unchanged", "unchanged"],
    );

    // VS Code's mcp.json may hold comments: the entry is found in the text, and only `code` adds one
    write(paths.vscodeJson(), '{\n  // mine\n  "servers": { "api-anything": { "command": "x" } }\n}\n');
    assert.equal((await setup({ agents: ["vscode"], share: false })).agents[0]!.mcp, "kept");
    write(paths.vscodeJson(), '{\n  // mine\n  "servers": {}\n}\n');
    assert.deepEqual(
      (await setup({ agents: ["vscode"], share: false })).agents.map((a) => [a.mcp, a.via]),
      [["added", "cli"]],
    );
    assert.equal(cliLog().length, 3);
  },
);

test("detect finds an agent by a file it writes, never by a directory left behind", () => {
  // empty directories: an uninstalled agent, or another tool's ~/.claude/skills
  for (const d of [
    join(home, ".claude", "skills"),
    paths.codexHome(),
    dirname(paths.cursorJson()),
    paths.hermesHome(),
    dirname(paths.geminiJson()),
    dirname(paths.vscodeJson()),
  ])
    mkdirSync(d, { recursive: true });
  mkdirSync(dirname(paths.desktopJson()), { recursive: true });
  assert.deepEqual(detect(), []);
  write(join(dirname(paths.cursorJson()), "argv.json"), "{}");
  write(join(paths.codexHome(), "auth.json"), "{}");
  write(join(dirname(paths.desktopJson()), "config.json"), "{}");
  write(paths.hermesYaml(), "{}");
  write(paths.geminiJson(), "{}");
  write(join(dirname(paths.vscodeJson()), "globalStorage", "storage.json"), "{}");
  assert.deepEqual(detect(), ["codex", "cursor", "claude-desktop", "hermes", "gemini", "vscode"]);
});

/** A Hermes config setup must not edit: the file keeps its shape, and the entry is printed to add by hand. */
test("hermes: servers indented 4 spaces are not edited; the entry is printed", async () => {
  write(paths.hermesYaml(), "mcp_servers:\n    other:\n        command: npx\n");
  const before = read(paths.hermesYaml());
  const r = await setup({ agents: ["hermes"], share: false });
  assert.equal(r.agents[0]!.mcp, "printed");
  assert.equal(read(paths.hermesYaml()), before, "the file is left as it was");
  assert.equal(existsSync(`${paths.hermesYaml()}.bak-api-anything`), false);
  assert.match(String(r.agents[0]!.entry), / {2}api-anything:\n {4}enabled: true\n {4}command: /);
});

test("hermes: an inline mcp_servers mapping is not edited; the entry is printed", async () => {
  write(paths.hermesYaml(), 'model: "other"\nmcp_servers: {other: {command: npx}}\n');
  const before = read(paths.hermesYaml());
  const r = await setup({ agents: ["hermes"], share: false });
  assert.equal(r.agents[0]!.mcp, "printed");
  assert.equal(read(paths.hermesYaml()), before, "the file is left as it was");
  assert.equal(existsSync(`${paths.hermesYaml()}.bak-api-anything`), false);
  assert.match(String(r.agents[0]!.entry), / {2}api-anything:/);
});

test("hermes: a 4-space api-anything entry is not duplicated; the entry is printed", async () => {
  write(paths.hermesYaml(), "mcp_servers:\n    api-anything:\n        command: x\n");
  const before = read(paths.hermesYaml());
  const r = await setup({ agents: ["hermes"], share: false });
  assert.equal(r.agents[0]!.mcp, "printed");
  assert.equal(read(paths.hermesYaml()), before, "the 4-space entry stands, no duplicate added");
  assert.equal(existsSync(`${paths.hermesYaml()}.bak-api-anything`), false);
});

test("hermes: a plain block, comment after the colon included, is edited", async () => {
  write(paths.hermesYaml(), "mcp_servers: # mine\n  other:\n    command: npx\n");
  const before = read(paths.hermesYaml());
  const r = await setup({ agents: ["hermes"], share: false });
  assert.equal(r.agents[0]!.mcp, "added");
  assert.ok(read(paths.hermesYaml()).startsWith(before), "the old config is kept as it was");
  assert.match(read(paths.hermesYaml()), / {2}api-anything:\n {4}enabled: true\n/);
});

const cliEnv = () => ({ ...homeEnv(home), PATH: [bin, dirname(process.execPath)].join(delimiter) });
const answered = (r: { code: number; stdout: string; stderr: string }) => ({
  ...r,
  out: JSON.parse(r.stdout.trim().split("\n").at(-1)!) as Record<string, unknown>,
});
const cli = async (...args: string[]) => answered(await runCli(process.env.API_ANYTHING_HOME!, args, cliEnv()));

test("CLI setup: --dry-run, --yes, --no-share, and no answer without a TTY", async () => {
  write(paths.cursorJson(), "{}");
  const dry = answered(
    await cliProcess(process.env.API_ANYTHING_HOME!, ["setup", "--dry-run", "--agents", "cursor"], cliEnv()),
  );
  assert.equal(dry.code, 0, dry.stderr);
  assert.equal((dry.out.agents as { mcp: string }[])[0]!.mcp, "would add");
  assert.match(dry.stderr, /dry run: nothing was changed/);
  assert.equal(read(paths.cursorJson()), "{}");

  const none = await cli("setup", "--agents", "cursor");
  assert.equal(none.out.shareAsked, false);
  assert.match(none.stderr, /Sharing: not asked yet/);
  assert.equal(loadSettings().askedAt, undefined, "nothing is shared until asked");

  const yes = await cli("setup", "--yes", "--agents", "cursor");
  assert.deepEqual([yes.out.share, loadSettings().share], [true, true]);
  assert.match(yes.stderr, /Cursor: already connected/);
  const no = await cli("setup", "--no-share", "--agents", "cursor");
  assert.deepEqual([no.out.share, loadSettings().share], [false, false]);

  // --share-only records the answer and touches no agent
  write(paths.cursorJson(), "{}");
  const only = await cli("setup", "--yes", "--share-only");
  assert.deepEqual([only.code, only.out.share, loadSettings().share], [0, true, true]);
  assert.equal(read(paths.cursorJson()), "{}");
  assert.match(only.stderr, /Sharing: on\. .*Turn it off with: api-anything setup --no-share --share-only/);
  assert.match(only.stderr, /Background verification: off, not asked/);
  const off = await cli("setup", "--no-share", "--share-only");
  assert.deepEqual([off.out.share, loadSettings().share], [false, false]);
  const unanswered = await cli("setup", "--share-only");
  assert.equal(unanswered.code, 1);
  assert.match(String(unanswered.out.error), /pass --yes or --no-share/);

  const both = await cli("setup", "--yes", "--no-share");
  assert.equal(both.code, 1);
  const bad = await cli("setup", "--agents", "vim");
  assert.match(String(bad.out.error), /unknown agent vim/);
});

/* --------------------------------------------------------- which agents */

/** Claude Code, Codex and Hermes installed, each with a config of its own. */
function three() {
  write(paths.claudeJson(), "{}");
  write(paths.codexToml(), 'model = "o3"\n');
  write(paths.hermesYaml(), 'model: "other"\n');
  return [read(paths.claudeJson()), read(paths.codexToml()), read(paths.hermesYaml())];
}
const configs = () => [read(paths.claudeJson()), read(paths.codexToml()), read(paths.hermesYaml())];

test("with no terminal and no --agents, setup connects nothing and says how to connect each agent found", async () => {
  const before = three();
  const r = await setup({ share: false });
  assert.equal(r.ok, true);
  assert.deepEqual([r.selection, r.found, r.agents], ["none", ["claude-code", "codex", "hermes"], []]);
  assert.deepEqual(
    r.notConnected.map((n) => [n.agent, n.command]),
    [
      ["claude-code", "api-anything setup --agents claude-code"],
      ["codex", "api-anything setup --agents codex"],
      ["hermes", "api-anything setup --agents hermes"],
    ],
  );
  assert.deepEqual(configs(), before, "no config was touched");
  assert.equal(existsSync(paths.claudeSkill()), false, "no skill installed");
  const text = summary(r);
  assert.match(
    text,
    /Claude Code: not connected: no terminal to ask; connect it with: api-anything setup --agents claude-code/,
  );
  assert.match(text, /Hermes: found, not connected \(always-on gateway\): add with --agents hermes/);
});

test("on a terminal it asks once which to connect; Hermes is never offered, and is only connected by name", async () => {
  three();
  const offered: unknown[] = [];
  const r = await setup({
    share: false,
    choose: async (offer, o) => {
      offered.push(offer, o);
      return ["codex"];
    },
  });
  assert.deepEqual(offered, [["claude-code", "codex"], { hermes: true }]);
  assert.deepEqual(
    r.agents.map((a) => [a.agent, a.mcp]),
    [["codex", "added"]],
  );
  assert.equal(read(paths.claudeJson()), "{}", "Claude Code was not chosen");
  assert.doesNotMatch(read(paths.hermesYaml()), /api-anything/);
  assert.deepEqual(
    r.notConnected.map((n) => [n.agent, n.reason]),
    [
      ["claude-code", "found, not chosen"],
      ["hermes", "found, not connected (always-on gateway)"],
    ],
  );
  // codex is connected now: a later run lists it neither as chosen nor as missing
  const again = await setup({ share: false, choose: async () => [] });
  assert.deepEqual(
    again.notConnected.map((n) => n.agent),
    ["claude-code", "hermes"],
  );
  // --agents all is every one found but Hermes; all,hermes adds it
  assert.deepEqual(
    (await setup({ agents: ["all"], share: false, dryRun: true })).agents.map((a) => a.agent),
    ["claude-code", "codex"],
  );
  assert.deepEqual(
    (await setup({ agents: ["all", "hermes"], share: false, dryRun: true })).agents.map((a) => a.agent),
    ["claude-code", "codex", "hermes"],
  );
});

test("--dry-run on a terminal asks nothing and reports what each offered agent would get", async () => {
  const before = three();
  let asked = false;
  const r = await setup({
    dryRun: true,
    choose: async () => {
      asked = true;
      return [];
    },
    ask: async () => {
      asked = true;
      return true;
    },
  });
  assert.equal(asked, false);
  assert.equal(r.selection, "would ask");
  assert.deepEqual(
    r.agents.map((a) => [a.agent, a.mcp]),
    [
      ["claude-code", "would add"],
      ["codex", "would add"],
    ],
  );
  assert.deepEqual(configs(), before);
  assert.match(summary(r), /Would ask which to connect \(Enter = all of Claude Code, Codex\)/);
  // with no terminal, a dry run says it would connect none
  assert.equal((await setup({ dryRun: true })).selection, "none");
});

test("the typed answer: Enter is every agent offered, numbers pick, n is none, anything else asks again", () => {
  const offer = ["claude-code", "codex", "cursor"] as const;
  assert.deepEqual(pickAgents("", [...offer]), [...offer]);
  assert.deepEqual(pickAgents(" 1,3 ", [...offer]), ["claude-code", "cursor"]);
  assert.deepEqual(pickAgents("2 3", [...offer]), ["codex", "cursor"]);
  assert.deepEqual(pickAgents("n", [...offer]), []);
  assert.equal(pickAgents("4", [...offer]), undefined);
  assert.equal(pickAgents("yes", [...offer]), undefined);
});

/* ------------------------------------------------------- share, verify */

test("the questions: sharing first (Enter = yes), then verification only after a yes (Enter = no)", async () => {
  const asked: [string, boolean][] = [];
  const answers = [true, false];
  const r = await setup({
    agents: [],
    ask: async (q, yes) => {
      asked.push([q, yes]);
      return answers.shift()!;
    },
  });
  assert.deepEqual(asked, [
    [QUESTION, true],
    [VERIFY_QUESTION, false],
  ]);
  assert.deepEqual([r.share, r.verify], [true, false]);
  assert.deepEqual([loadSettings().share, loadSettings().verify], [true, false]);
  assert.doesNotMatch(QUESTION, /test a few new operations/, "the sharing question no longer covers verification");
  assert.match(
    summary(r),
    /Sharing: on\..*\n.*Background verification: off\. Turn it on with: api-anything setup --verify/,
  );
  // answered: neither is asked again
  const again = await setup({ agents: [], ask: async () => assert.fail("asked again") });
  assert.deepEqual([again.share, again.verify], [true, false]);

  // a no to sharing: verification is not asked, and is off
  rmSync(settingsFile());
  asked.length = 0;
  const no = await setup({
    agents: [],
    ask: async (q, yes) => {
      asked.push([q, yes]);
      return false;
    },
  });
  assert.deepEqual(asked, [[QUESTION, true]]);
  assert.deepEqual([no.share, no.verify], [false, false]);
});

test("an install that answered the old question keeps verification as it answered, recorded once in settings", () => {
  // the old question: "... and test a few new operations a day from your network"
  write(settingsFile(), JSON.stringify({ share: true, askedAt: "2026-01-01T00:00:00.000Z" }));
  assert.equal(loadSettings().verify, true);
  const file = json(settingsFile());
  assert.deepEqual([file.verify, file.verifyAskedAt, file.verifyFrom], [true, "2026-01-01T00:00:00.000Z", "migrated"]);
  write(settingsFile(), JSON.stringify({ share: false, askedAt: "2026-01-01T00:00:00.000Z" }));
  assert.equal(loadSettings().verify, false);
  assert.equal(json(settingsFile()).verify, false);
  // a new install's yes to sharing alone never turns verification on
  rmSync(settingsFile());
  saveSettings({ share: true, askedAt: "2026-11-01T00:00:00.000Z" });
  assert.equal(loadSettings().verify, false);
  assert.equal(json(settingsFile()).verifyFrom, undefined);
});

test("CLI: --verify and --no-verify, with --share-only too; verification needs sharing on", async () => {
  const off = await cli("setup", "--verify", "--share-only");
  assert.equal(off.code, 1);
  assert.match(String(off.out.error), /needs sharing on/);
  const on = await cli("setup", "--yes", "--verify", "--share-only");
  assert.equal(on.code, 0, on.stderr);
  assert.deepEqual([on.out.share, on.out.verify, loadSettings().verify], [true, true, true]);
  assert.match(on.stderr, /Background verification: on\. An idle server tests up to 20 new shared operations a day/);
  const noVerify = await cli("setup", "--no-verify", "--share-only");
  assert.deepEqual([noVerify.out.share, noVerify.out.verify, loadSettings().verify], [true, false, false]);
  // a no to sharing turns verification off with it
  await cli("setup", "--verify", "--share-only");
  assert.equal(loadSettings().verify, true);
  await cli("setup", "--no-share", "--share-only");
  assert.deepEqual([loadSettings().share, loadSettings().verify], [false, false]);
  const both = await cli("setup", "--verify", "--no-verify", "--share-only");
  assert.match(String(both.out.error), /contradict/);
  // no terminal: an agent's run names the agent and records only the answers it was given
  write(paths.cursorJson(), "{}");
  const agent = await cli("setup", "--agents", "cursor", "--yes");
  assert.equal(agent.code, 0, agent.stderr);
  assert.equal((agent.out.agents as { mcp: string }[])[0]!.mcp, "added");
});

/* ----------------------------------------------------------------- pin */

test(
  "--pin writes this version into every config it writes, and moves an older pin of setup's own entry",
  posix,
  async () => {
    fakeExe("npx");
    fakeExe("node");
    write(paths.claudeJson(), "{}");
    write(paths.cursorJson(), "{}");
    write(paths.codexToml(), 'model = "o3"\n');
    write(paths.hermesYaml(), "mcp_servers:\n  other:\n    command: x\n");
    assert.deepEqual(serverEntry(true).args, ["-y", `api-anything@${VERSION}`, "mcp"]);
    const pinned = launch(serverEntry(true)).args;
    assert.deepEqual(pinned.slice(2), ["npx", `api-anything@${VERSION}`, "mcp"]);
    const r = await setup({ agents: ["claude-code", "cursor", "codex", "hermes"], pin: true, share: false });
    assert.deepEqual(
      r.agents.map((a) => [a.agent, a.mcp, a.pinned]),
      [
        ["claude-code", "added", VERSION],
        ["cursor", "added", VERSION],
        ["codex", "added", VERSION],
        ["hermes", "added", VERSION],
      ],
    );
    assert.deepEqual(json(paths.claudeJson()).mcpServers["api-anything"], { command: "/bin/sh", args: pinned });
    assert.deepEqual(json(paths.cursorJson()).mcpServers["api-anything"], launch(guiServer(true)));
    assert.match(
      read(paths.codexToml()),
      new RegExp(`, "npx", "api-anything@${VERSION.replaceAll(".", "\\.")}", "mcp"\\]`),
    );
    assert.match(
      read(paths.hermesYaml()),
      new RegExp(`/npx","api-anything@${VERSION.replaceAll(".", "\\.")}","mcp"\\]`),
    );
    assert.deepEqual(
      configPins().map((p) => [p.agent, p.pinned]),
      [
        ["claude-code", VERSION],
        ["codex", VERSION],
        ["cursor", VERSION],
        ["hermes", VERSION],
      ],
    );

    // a run without --pin leaves a pinned entry as it is
    const plain = await setup({ agents: ["claude-code"], share: false });
    assert.deepEqual([plain.agents[0]!.mcp, plain.agents[0]!.pinned], ["kept", VERSION]);

    // an older version pinned them: --pin from this one moves each pin, and keeps the rest of the entry
    const old = ["-y", "api-anything@0.0.1", "mcp"];
    write(
      paths.claudeJson(),
      JSON.stringify({ mcpServers: { "api-anything": { type: "stdio", command: "npx", args: old, env: {} } } }),
    );
    write(paths.cursorJson(), JSON.stringify({ mcpServers: { "api-anything": { ...guiServer(), args: old } } }));
    write(
      paths.codexToml(),
      `model = "o3"\n\n[mcp_servers.api-anything]\ncommand = "npx"\nargs = ["-y", "api-anything@0.0.1", "mcp"]\nstartup_timeout_sec = 30\n`,
    );
    write(
      paths.hermesYaml(),
      `mcp_servers:\n  api-anything:\n    enabled: true\n    command: "${guiServer().command}"\n    args: ${JSON.stringify(old)}\n  other:\n    command: x\n`,
    );
    assert.deepEqual(
      configPins().map((p) => p.pinned),
      ["0.0.1", "0.0.1", "0.0.1", "0.0.1"],
    );
    const dry = await setup({ agents: ["claude-code", "cursor", "codex", "hermes"], pin: true, dryRun: true });
    assert.deepEqual(
      dry.agents.map((a) => a.mcp),
      ["would update", "would update", "would update", "would update"],
    );
    assert.match(summary(dry), new RegExp(`pin would move to api-anything@${VERSION.replaceAll(".", "\\.")}`));
    const moved = await setup({ agents: ["claude-code", "cursor", "codex", "hermes"], pin: true, share: false });
    assert.deepEqual(
      moved.agents.map((a) => [a.mcp, a.pinned]),
      [
        ["updated", VERSION],
        ["updated", VERSION],
        ["updated", VERSION],
        ["updated", VERSION],
      ],
    );
    assert.deepEqual(json(paths.claudeJson()).mcpServers["api-anything"], {
      type: "stdio",
      command: "/bin/sh",
      args: pinned,
      env: {},
    });
    assert.match(read(paths.codexToml()), /startup_timeout_sec = 30\n$/, "the table's other keys are kept");
    assert.match(read(paths.hermesYaml()), / {2}other:\n {4}command: x\n$/, "the other server is kept");
    assert.deepEqual(
      configPins().map((p) => p.pinned),
      [VERSION, VERSION, VERSION, VERSION],
    );

    // an entry setup did not write (a global install) is never touched, pin or not
    const own = { command: "api-anything", args: ["mcp"] };
    write(paths.cursorJson(), JSON.stringify({ mcpServers: { "api-anything": own } }));
    assert.equal((await setup({ agents: ["cursor"], pin: true, share: false })).agents[0]!.mcp, "kept");
    assert.deepEqual(json(paths.cursorJson()).mcpServers["api-anything"], own);
    assert.equal(configPins().find((p) => p.agent === "cursor")?.pinned, "custom");
  },
);

test("moving a pin changes only the launch: the npx it names, env, cwd and other fields stay", posix, async () => {
  fakeExe("npx");
  fakeExe("node");
  const old = ["-y", "api-anything@0.0.1", "mcp"];
  const pinned = (npx: string) => launch({ command: npx, args: serverEntry(true).args });
  const custom = { API_ANYTHING_LOCAL_ONLY: "1", API_ANYTHING_HOME: "/data/aa" };
  write(
    paths.cursorJson(),
    JSON.stringify({
      mcpServers: {
        "api-anything": { command: "/custom/npx", args: old, env: { PATH: "/my/bin", ...custom }, cwd: "/work" },
      },
    }),
  );
  // no PATH: the GUI entry's is merged in, beside the user's own variables
  write(
    paths.desktopJson(),
    JSON.stringify({ mcpServers: { "api-anything": { command: "npx", args: old, env: { ...custom } } } }),
  );
  write(
    paths.vscodeJson(),
    JSON.stringify({
      servers: {
        "api-anything": {
          type: "stdio",
          command: "/opt/npx",
          args: ["-y", "api-anything", "mcp"],
          env: { PATH: "/x", ...custom },
          envFile: "/e",
        },
      },
    }),
  );
  write(
    paths.codexToml(),
    `[mcp_servers.api-anything]\ncommand = "/opt/bin/npx"\nargs = ["-y", "api-anything@0.0.1", "mcp"]\nenv = { API_ANYTHING_LOCAL_ONLY = "1" }\n`,
  );
  write(
    paths.hermesYaml(),
    `mcp_servers:\n  api-anything:\n    command: "/opt/bin/npx"\n    args: ${JSON.stringify(old)}\n    env:\n      API_ANYTHING_HOME: "/data/aa"\n  other:\n    command: x\n`,
  );
  const agents = ["cursor", "claude-desktop", "vscode", "codex", "hermes"] as const;
  const r = await setup({ agents: [...agents], pin: true, share: false });
  assert.deepEqual(
    r.agents.map((a) => [a.agent, a.mcp, a.pinned]),
    agents.map((a) => [a, "updated", VERSION]),
  );
  assert.deepEqual(json(paths.cursorJson()).mcpServers["api-anything"], {
    ...pinned("/custom/npx"),
    env: { PATH: "/my/bin", ...custom },
    cwd: "/work",
  });
  assert.deepEqual(json(paths.desktopJson()).mcpServers["api-anything"], {
    ...pinned("npx"),
    env: { ...custom, PATH: guiServer().env!.PATH },
  });
  assert.deepEqual(json(paths.vscodeJson()).servers["api-anything"], {
    type: "stdio",
    ...pinned("/opt/npx"),
    env: { PATH: "/x", ...custom },
    envFile: "/e",
  });
  assert.equal(
    read(paths.codexToml()),
    `[mcp_servers.api-anything]\ncommand = "/bin/sh"\nargs = [${pinned("/opt/bin/npx")
      .args.map((a) => JSON.stringify(a))
      .join(", ")}]\nenv = { API_ANYTHING_LOCAL_ONLY = "1" }\n`,
  );
  assert.equal(
    read(paths.hermesYaml()),
    `mcp_servers:\n  api-anything:\n    command: "/bin/sh"\n    args: ${JSON.stringify(pinned("/opt/bin/npx").args)}\n    env:\n      PATH: ${JSON.stringify(guiServer().env!.PATH)}\n      API_ANYTHING_HOME: "/data/aa"\n  other:\n    command: x\n`,
  );
  // moved: a second run has nothing to change
  const again = await setup({ agents: [...agents], pin: true, share: false });
  assert.deepEqual(
    again.agents.map((a) => a.mcp),
    agents.map(() => "unchanged"),
  );
  // a Hermes entry with no env gets one holding PATH, after its other keys
  write(paths.hermesYaml(), `mcp_servers:\n  api-anything:\n    command: npx\n    args: ${JSON.stringify(old)}\n`);
  await setup({ agents: ["hermes"], pin: true, share: false });
  assert.equal(
    read(paths.hermesYaml()),
    `mcp_servers:\n  api-anything:\n    command: "/bin/sh"\n    args: ${JSON.stringify(pinned("npx").args)}\n    env:\n      PATH: ${JSON.stringify(guiServer().env!.PATH)}\n`,
  );
});

test("CLI: mcp --print-config --pin prints the pinned npx form; status shows each config's pin", async () => {
  const npx = fakeExe("npx");
  const { stdout } = await runCli(process.env.API_ANYTHING_HOME!, ["mcp", "--print-config", "--pin"], cliEnv());
  // a word with a backslash in it is quoted
  assert.ok(stdout.includes(`${win ? `'${npx}'` : npx} -y api-anything@${VERSION} mcp`), stdout);
  write(paths.claudeJson(), JSON.stringify({ mcpServers: { "api-anything": SERVER } }));
  const s = await cli("status");
  assert.deepEqual(s.out.configs, [{ agent: "claude-code", file: paths.claudeJson(), pinned: false }]);
});

/* ------------------------------------------------------- what setup writes */

test("Windows, which has no sh, keeps the plain npx entry", posix, () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  try {
    assert.deepEqual(launch(SERVER), { command: "npx", args: ["-y", "api-anything", "mcp"] });
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
  assert.equal(launch(SERVER).command, "/bin/sh");
});

test("Windows: a CLI that is a .cmd is not started, and an entry with npx.CMD is setup's own", posix, async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  process.env.PATHEXT = ".EXE;.CMD";
  for (const name of ["claude", "codex", "gemini"]) {
    const file = join(bin, `${name}.CMD`);
    writeFileSync(file, `#!/bin/sh\necho ran >> ${join(home, "ran")}\n`);
    chmodSync(file, 0o755);
  }
  const old = { command: join(bin, "npx.CMD"), args: ["-y", "api-anything@0.7.0", "mcp"] };
  write(paths.cursorJson(), JSON.stringify({ mcpServers: { "api-anything": old } }));
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  try {
    const r = await setup({ agents: ["claude-code", "codex", "gemini", "cursor"], pin: true, share: false });
    assert.deepEqual(
      r.agents.map((a) => [a.agent, a.mcp, a.via]),
      [
        ["claude-code", "added", "file"],
        ["codex", "added", "file"],
        ["gemini", "added", "file"],
        ["cursor", "updated", "file"],
      ],
    );
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
  assert.equal(existsSync(join(home, "ran")), false);
  for (const file of [paths.claudeJson(), paths.geminiJson(), paths.cursorJson()])
    assert.ok(json(file).mcpServers["api-anything"].args.includes(`api-anything@${VERSION}`), file);
});

test(
  "Windows: an entry in a config with comments is kept, though the agent's .cmd cannot be started",
  posix,
  async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    process.env.PATHEXT = ".EXE;.CMD";
    writeFileSync(join(bin, "code.CMD"), "");
    chmodSync(join(bin, "code.CMD"), 0o755);
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    try {
      const text = '{\n  // mine\n  "servers": { "api-anything": { "command": "x" } }\n}\n';
      write(paths.vscodeJson(), text);
      assert.equal((await setup({ agents: ["vscode"], share: false })).agents[0]!.mcp, "kept");
      assert.equal(read(paths.vscodeJson()), text);
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  },
);

test("on a system that tells cases apart, NPX is the user's own program", posix, async () => {
  const mine = { command: "/opt/tools/NPX", args: ["-y", "api-anything", "mcp"] };
  write(paths.cursorJson(), JSON.stringify({ mcpServers: { "api-anything": mine } }));
  assert.equal((await setup({ agents: ["cursor"], share: false })).agents[0]!.mcp, "kept");
  assert.deepEqual(json(paths.cursorJson()).mcpServers["api-anything"], mine);
});

test("the command holds nothing a client would expand or have to escape", posix, () => {
  const script = launch(SERVER).args[1]!;
  assert.ok(!script.includes("${"), "Claude Code, Cursor, VS Code and Hermes expand a braced name");
  assert.doesNotMatch(script, /['\\\n]/);
  assert.deepEqual(launch(guiServer(true)).args.slice(0, 2), ["-c", script], "npx's path is an argument, not in it");
});

test(
  "setup run again moves its old npx entries to the new form, and keeps env, pins and every other field",
  posix,
  async () => {
    fakeExe("npx");
    fakeExe("node");
    const env = { API_ANYTHING_HOME: "/data/a b", API_ANYTHING_LOCAL_ONLY: "1" };
    const old = (pkg: string, command = "npx") => ({ command, args: ["-y", pkg, "mcp"] });
    const now = (pkg: string, command = "npx") => launch(old(pkg, command));
    const path = guiServer().env!.PATH!;
    const servers = (e: object) => JSON.stringify({ mcpServers: { other: { command: "x" }, "api-anything": e } });
    write(paths.claudeJson(), servers({ type: "stdio", ...old("api-anything"), env }));
    write(paths.cursorJson(), servers({ ...old("api-anything", "/nvm/v22/bin/npx"), env: { PATH: "/p", ...env } }));
    write(paths.desktopJson(), servers({ ...old("api-anything@0.7.0"), env }));
    write(paths.geminiJson(), servers({ ...old("api-anything"), trust: true }));
    write(
      paths.vscodeJson(),
      JSON.stringify({ servers: { "api-anything": { type: "stdio", ...old("api-anything"), envFile: "/e" } } }),
    );
    const toml = (command: string, args: string) =>
      `[mcp_servers.api-anything]\ncommand = ${command}\nargs = ${args}\nstartup_timeout_sec = 30\n\n[mcp_servers.api-anything.env]\nAPI_ANYTHING_HOME = "/data/a b"\n`;
    write(paths.codexToml(), toml('"npx"', '["-y", "api-anything@0.7.0", "mcp"]'));
    const yaml = (command: string, args: string[]) =>
      `mcp_servers:\n  api-anything:\n    enabled: true\n    command: ${command}\n    args: ${JSON.stringify(args)}\n    env:\n      PATH: "/p"\n      API_ANYTHING_HOME: "/data/a b"\n  other:\n    command: x\n`;
    write(paths.hermesYaml(), yaml("/nvm/v22/bin/npx", old("api-anything").args));
    const files = [
      paths.claudeJson(),
      paths.codexToml(),
      paths.cursorJson(),
      paths.desktopJson(),
      paths.hermesYaml(),
      paths.geminiJson(),
      paths.vscodeJson(),
    ];
    const before = files.map(read);
    const pins = configPins();
    assert.deepEqual(
      pins.map((p) => p.pinned),
      [false, "0.7.0", false, "0.7.0", false, false, false],
    );

    const dry = await setup({ agents: [...ALL], dryRun: true });
    assert.deepEqual(
      dry.agents.map((a) => a.mcp),
      ALL.map(() => "would update"),
    );
    assert.match(summary(dry), /Codex: entry would be updated, so npx no longer stays running beside the server/);
    assert.deepEqual(files.map(read), before);
    assert.ok(!files.some((f) => existsSync(`${f}.bak-api-anything`)));

    const r = await setup({ agents: [...ALL], share: false });
    assert.deepEqual(
      r.agents.map((a) => [a.mcp, a.pinned, a.backup]),
      files.map((f, i) => ["updated", pins[i]!.pinned || undefined, `${f}.bak-api-anything`]),
    );
    assert.match(summary(r), /Codex: entry updated, so npx .* \(pinned to api-anything@0\.7\.0\)/);
    assert.deepEqual(
      files.map((f) => read(`${f}.bak-api-anything`)),
      before,
    );
    const entry = (file: string) => json(file).mcpServers["api-anything"];
    assert.deepEqual(entry(paths.claudeJson()), { type: "stdio", ...now("api-anything"), env });
    assert.deepEqual(json(paths.claudeJson()).mcpServers.other, { command: "x" });
    assert.deepEqual(entry(paths.cursorJson()), {
      ...now("api-anything", "/nvm/v22/bin/npx"),
      env: { PATH: "/p", ...env },
    });
    assert.deepEqual(entry(paths.desktopJson()), { ...now("api-anything@0.7.0"), env: { ...env, PATH: path } });
    assert.deepEqual(entry(paths.geminiJson()), { ...now("api-anything"), trust: true });
    assert.deepEqual(json(paths.vscodeJson()).servers["api-anything"], {
      type: "stdio",
      ...now("api-anything"),
      envFile: "/e",
      env: { PATH: path },
    });
    assert.equal(
      read(paths.codexToml()),
      toml(
        '"/bin/sh"',
        `[${now("api-anything@0.7.0")
          .args.map((a) => JSON.stringify(a))
          .join(", ")}]`,
      ),
    );
    assert.equal(read(paths.hermesYaml()), yaml('"/bin/sh"', now("api-anything", "/nvm/v22/bin/npx").args));

    assert.deepEqual(configPins(), pins, "status reports the same pins from the new form");
    const after = files.map(read);
    const again = await setup({ agents: [...ALL], share: false });
    assert.ok(again.agents.every((a) => a.mcp === "unchanged" || a.mcp === "kept"));
    assert.deepEqual(files.map(read), after);

    // --pin moves the pin of the new form too
    const pinned = await setup({ agents: [...ALL], pin: true, share: false });
    assert.deepEqual(
      pinned.agents.map((a) => [a.mcp, a.pinned]),
      ALL.map(() => ["updated", VERSION]),
    );
    assert.deepEqual(entry(paths.claudeJson()), { type: "stdio", ...now(`api-anything@${VERSION}`), env });
  },
);

test("an npx or sh entry setup did not write stays as it is, --pin or not", posix, async () => {
  const { command, args } = launch(SERVER);
  for (const mine of [
    { command: "npx", args: ["-y", "api-anything", "mcp", "--allow-writes"] },
    { command: "npx", args: ["api-anything", "mcp"] },
    { command, args: [...args, "--allow-writes"] },
    { command, args: ["-c", "exec api-anything mcp"] },
    { command, args: ["-c", `sleep 1; ${args[1]}`, ...args.slice(2)] },
  ]) {
    write(paths.cursorJson(), JSON.stringify({ mcpServers: { "api-anything": mine } }));
    const before = read(paths.cursorJson());
    for (const pin of [false, true])
      assert.equal((await setup({ agents: ["cursor"], pin, share: false })).agents[0]!.mcp, "kept");
    assert.equal(read(paths.cursorJson()), before);
    assert.deepEqual(
      configPins().map((p) => p.pinned),
      ["custom"],
    );
  }
});

/**
 * An npx in a directory whose name needs quoting: it prints noise, tries to read stdin, then runs the -c
 * command with the package's bin first on PATH, as npm does. The program answers its stdin back, as JSON.
 */
function stubNpx(body = 'PATH="$here/pkg bin:$PATH" sh -c "$5"') {
  const dir = join(home, `it's a "dir" $HOME`);
  mkdirSync(join(dir, "pkg bin"), { recursive: true });
  const exe = (file: string, text: string) => {
    writeFileSync(file, text);
    chmodSync(file, 0o755);
  };
  exe(
    join(dir, "npx"),
    `#!/bin/sh
here=$(dirname "$0")
{ echo $$; pwd; cat; printf "%s\\n" "$@"; } > "$here/log"
echo "added 100 packages"; echo "npm notice noise" >&2
${body}
code=$?
echo "/more noise"
exit $code
`,
  );
  exe(
    join(dir, "pkg bin", "api-anything"),
    `#!${process.execPath}
process.on("SIGTERM", () => process.exit(43));
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => console.log(JSON.stringify({ pid: process.pid, ppid: process.ppid, cwd: process.cwd(), argv: process.argv.slice(2), input })));
process.stderr.write("server up\\n");
`,
  );
  return { npx: join(dir, "npx"), log: () => read(join(dir, "log")).trimEnd().split("\n") };
}

/** Runs an entry as a client does: no shell of its own, stdin written at once. */
function run(e: { command: string; args: string[] }, o: { input?: string; onUp?: (c: ChildProcess) => void }) {
  const child = spawn(e.command, e.args, { cwd: home, env: { ...process.env, PATH: "/usr/bin:/bin" } });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => {
    stdout += d;
  });
  child.stderr.on("data", (d) => {
    const up = stderr.includes("server up");
    stderr += d;
    if (!up && stderr.includes("server up")) o.onUp?.(child);
  });
  child.stdin.on("error", () => {}); // it may exit before it reads
  if (o.input !== undefined) child.stdin.end(o.input);
  return new Promise<{ pid: number; code: number | null; stdout: string; stderr: string }>((resolve) =>
    child.on("close", (code) => resolve({ pid: child.pid!, code, stdout, stderr })),
  );
}

test(
  "the command run for real: the server replaces the shell, and stdin, stdout and signals are its own",
  posix,
  async () => {
    const stub = stubNpx();
    const e = launch({ command: stub.npx, args: ["-y", "api-anything@1.2.3", "mcp"] });
    const input = `{"jsonrpc":"2.0","id":1}\n  a line with "quotes" \\ and $HOME\n${"x".repeat(200_000)}\n`;
    const r = await run(e, { input });
    assert.equal(r.code, 0, r.stderr);
    const said = JSON.parse(r.stdout); // stdout is the server's one line: npx's noise is nowhere in it
    assert.equal(said.input, input);
    assert.deepEqual([said.pid, said.ppid], [r.pid, process.pid], "the client's child is the server itself");
    assert.deepEqual([said.argv, said.cwd], [["mcp"], realpathSync(home)]);
    assert.match(r.stderr, /npm notice noise/, "what npx says on stderr is in the client's log");
    const [npxPid, cwd, ...args] = stub.log();
    assert.throws(() => process.kill(Number(npxPid), 0), /ESRCH/, "npx is gone");
    // no line of the input between them: npx got no stdin
    assert.deepEqual([cwd, ...args], ["/", "-y", "-p", "api-anything@1.2.3", "-c", "command -v api-anything"]);

    const killed = await run(e, { onUp: (c) => c.kill("SIGTERM") });
    assert.equal(killed.code, 43, "the server got the signal and chose its exit code");
    // flags after "mcp" reach the server, as in the plain npx entry
    const flags = await run({ ...e, args: [...e.args, "--sites", "a b"] }, { input: "" });
    assert.deepEqual(JSON.parse(flags.stdout).argv, ["mcp", "--sites", "a b"]);
  },
);

test(
  "the command run for real: an npx that fails, finds nothing or is missing ends in one plain line",
  posix,
  async () => {
    for (const [body, why] of [
      ["echo npm error network >&2; (exit 1)", /npm error network/],
      ["true", /npm notice noise/],
      [undefined, /not found|No such file/],
    ] as const) {
      const npx = body ? stubNpx(body).npx : join(home, "gone", "npx");
      const r = await run(launch({ command: npx, args: ["-y", "api-anything", "mcp"] }), { input: "{}\n" });
      assert.equal(r.code, 1);
      assert.equal(r.stdout, "");
      assert.match(r.stderr, why);
      assert.match(
        r.stderr.trimEnd().split("\n").at(-1)!,
        /^api-anything: the MCP server did not start: npx could not find or download api-anything\. .* run in a terminal: npx -y api-anything --version$/,
      );
    }
  },
);

test("OpenCode: a command or a config is detected, a directory alone is not", async () => {
  const dir = join(home, ".config", "opencode");
  mkdirSync(dir, { recursive: true });
  assert.deepEqual(detect(), []);
  const exe = join(bin, win ? "opencode.cmd" : "opencode");
  write(exe, "");
  chmodSync(exe, 0o755);
  assert.deepEqual(detect(), ["opencode"]);
  const dry = await setup({ agents: ["all"], dryRun: true });
  assert.equal(dry.agents[0]!.mcp, "would add");
  const file = join(dir, "opencode.jsonc");
  assert.ok(!existsSync(file));
  rmSync(exe);
  const r = await cli("setup", "--agents", "opencode", "--no-share");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /OpenCode: connected/);
  assert.deepEqual(json(file), {
    mcp: { servers: { "api-anything": { type: "local", command: [SHELL.command, ...SHELL.args] } } },
  });
  skillAt(join(dir, "skills", "api-anything"));
  const before = read(file);
  const again = await setup({
    choose: async (offer) => {
      assert.deepEqual(offer, ["opencode"]);
      return pickAgents("1", offer)!;
    },
  });
  assert.equal(again.selection, "asked");
  assert.equal(again.agents[0]!.mcp, "unchanged");
  assert.equal(read(file), before);
  assert.ok(!existsSync(`${file}.bak-api-anything`));
});

test("OpenCode: edits the existing XDG file and keeps comments, settings and other servers", async () => {
  process.env.XDG_CONFIG_HOME = join(home, "xdg");
  const file = join(home, "xdg", "opencode", "opencode.json");
  const before = `{
  // preserve this
  "model": "example/model",
  "mcp": { "servers": {
    "other": { "type": "local", "command": ["other"] }, /* keep */
  } },
}`;
  write(file, before);
  assert.deepEqual(detect(), ["opencode"]);
  const install = async (pin = false) => (await setup({ agents: ["opencode"], share: false, pin })).agents[0]!;
  assert.equal((await install()).mcp, "added");
  write(`${file}c`, "{}");
  assert.equal((await install(true)).mcp, "updated");
  assert.deepEqual(configPins(), [{ agent: "opencode", file, pinned: VERSION }]);
  assert.equal(read(`${file}c`), "{}");
  assert.equal(read(`${file}.bak-api-anything`), before);
  const after = read(file);
  for (const s of ["// preserve this", "/* keep */", "example/model", '"other"', `api-anything@${VERSION}`])
    assert.ok(after.includes(s), s);
  assert.equal((await install(true)).mcp, "unchanged");
  assert.equal(read(file), after);
});

test("OpenCode: custom directory, explicit file and a conflicting registration", async () => {
  const dir = join(home, "custom");
  process.env.OPENCODE_CONFIG_DIR = dir;
  const file = join(home, "user", "settings.jsonc");
  process.env.OPENCODE_CONFIG = file;
  const install = () => setup({ agents: ["opencode"], pin: true, share: false });
  assert.equal((await install()).agents[0]!.file, file);
  skillAt(join(dir, "skills", "api-anything"));
  assert.ok(!existsSync(join(dir, "opencode.jsonc")));
  for (const mcp of [
    { servers: { "api-anything": { type: "local", command: ["private-command"] } } },
    { "api-anything": { type: "local", command: ["private-command"] } },
  ]) {
    const before = JSON.stringify({ mcp });
    write(file, before);
    const r = await install();
    assert.equal(r.agents[0]!.mcp, "kept");
    assert.ok(!JSON.stringify(r).includes("private-command"));
    assert.equal(read(file), before);
    assert.equal(configPins()[0]!.pinned, "custom");
  }
});

test("OpenCode: malformed and ambiguous configurations stay untouched", async () => {
  const file = join(home, ".config", "opencode", "opencode.jsonc");
  for (const text of ['{"private-value":', "[]", '{"mcp":null}', '{"mcp":{"servers":[]}}', '{"mcp":{}, "mcp":{}}']) {
    write(file, text);
    const r = await setup({ agents: ["opencode"], share: false });
    assert.equal(r.agents[0]!.mcp, "failed");
    assert.ok(!JSON.stringify(r).includes("private-value"));
    assert.equal(read(file), text);
    assert.ok(!existsSync(`${file}.bak-api-anything`));
  }
});

test("OpenCode: pinning preserves command comments and options, and overlapping registrations are refused", async () => {
  const dir = join(home, ".config", "opencode");
  const file = join(dir, "opencode.jsonc");
  const before = `{"mcp":{"servers":{"api-anything":{
    "type":"local","command":["npx","-y", /* package */ "api-anything","mcp"],"cwd":"."
  }}}}`;
  write(file, before);
  const install = async () => (await setup({ agents: ["opencode"], pin: true, share: false })).agents[0]!;
  assert.equal((await install()).mcp, "updated");
  const after = read(file);
  assert.ok(after.includes("/* package */"));
  const run = launch(serverEntry(true));
  assert.deepEqual(JSON.parse(after.replace("/* package */", "")).mcp.servers["api-anything"], {
    type: "local",
    command: [run.command, ...run.args],
    cwd: ".",
  });
  process.env.OPENCODE_CONFIG_CONTENT = before;
  assert.equal((await install()).mcp, "failed");
  delete process.env.OPENCODE_CONFIG_CONTENT;
  write(join(dir, "opencode.json"), before);
  assert.equal((await install()).mcp, "failed");
  assert.equal(read(file), after);
  assert.equal(read(join(dir, "opencode.json")), before);
});
