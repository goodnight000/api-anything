/** node:sqlite, loaded on first use with its one "experimental" warning dropped. */
import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { without } from "./quiet.js";

let sqlite: typeof import("node:sqlite") | undefined;

/** A static import of node:sqlite would warn before any filter could run. */
function load(): typeof import("node:sqlite") {
  sqlite ??= without(
    "SQLite is an experimental",
    () => createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite"),
  );
  return sqlite;
}

/** Open a database read-only. */
export function openReadOnly(file: string): DatabaseSync {
  return new (load().DatabaseSync)(file, { readOnly: true });
}

/** Open a database read-write, creating it when missing. */
export function openReadWrite(file: string): DatabaseSync {
  return new (load().DatabaseSync)(file);
}
