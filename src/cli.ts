#!/usr/bin/env node
/**
 * api-anything CLI entry point. `--version`, the usage and a command's `--help` print from here; any
 * other command line loads the CLI itself (cli-main.ts), with Node's compile cache on, so a later run
 * skips compiling its modules again.
 */
import * as nodeModule from "node:module";
import { fileURLToPath } from "node:url";
import { HELP, usage } from "./cli-help.js";
import { VERSION } from "./version.js";

/**
 * What an exact, flag-free help or version request prints; undefined for anything else. An extra or
 * unknown argument goes to cli-main, so its parse errors and exit codes stay the CLI's own.
 */
function quickAnswer(argv: string[]): string | undefined {
  const help = (a: string | undefined) => a === "--help" || a === "-h";
  if (argv.length === 0 || (argv.length === 1 && help(argv[0]))) return `${usage(VERSION)}\n`;
  if (argv.length === 1 && argv[0] === "--version") return `${VERSION}\n`;
  // an own key only: `toString` is on every object
  if (argv.length === 2 && help(argv[1]) && Object.hasOwn(HELP, argv[0]!)) return `${HELP[argv[0]!]}\n`;
  return undefined;
}

const argv = process.argv.slice(2);
const quick = quickAnswer(argv);
if (quick !== undefined) process.stdout.write(quick);
else {
  try {
    nodeModule.enableCompileCache?.();
  } catch {
    // no cache directory to write to: the CLI only runs slower
  }
  const { main } = await import("./cli-main.js");
  await main(argv, fileURLToPath(import.meta.url));
}
