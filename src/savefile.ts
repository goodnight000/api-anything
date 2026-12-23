/**
 * Where a file read's bytes go (files.ts): to a directory its caller named, or back to a library
 * caller. An agent never names the directory: it is a flag or a variable of the process it talks to.
 */
import { randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  linkSync,
  openSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { bytesOf } from "./files.js";

/** `dir` as the directory it really is, links resolved; throws when it is none. */
export function filesDirectory(dir: string): string {
  let real: string;
  try {
    real = realpathSync(dir);
  } catch (e) {
    throw new Error(`cannot use the files directory ${dir} (${(e as NodeJS.ErrnoException).code ?? "unreadable"})`);
  }
  if (!statSync(real).isDirectory()) throw new Error(`the files directory ${dir} is not a directory`);
  return real;
}

const code = (e: unknown) => (e as NodeJS.ErrnoException).code;

/** Give `tmp` the name `path`, unless something has it: false then, and `path` is as it was. */
export function claimName(tmp: string, path: string): boolean {
  try {
    // atomic, and it fails on any name in use, a dangling link's too
    linkSync(tmp, path);
    rmSync(tmp);
    return true;
  } catch (e) {
    if (code(e) === "EEXIST") return false;
  }
  // a file system with no hard links (exFAT, some shares): the name is taken first, then replaced by the whole file
  try {
    closeSync(openSync(path, "wx", 0o600));
  } catch (e) {
    if (code(e) === "EEXIST") return false;
    throw e;
  }
  try {
    renameSync(tmp, path);
  } catch (e) {
    rmSync(path, { force: true });
    throw e;
  }
  return true;
}

/**
 * Save `bytes` in `dir` as `name` (a `plainName`), mode 0600, and return the path. Never over another
 * file and never through a link: a name in use takes a number. The bytes are written under a temporary
 * name first, so the final one never holds part of a file.
 */
export function saveFile(dir: string, name: string, bytes: Uint8Array): string {
  const real = filesDirectory(dir);
  const tmp = join(real, `.api-anything-${randomUUID()}.part`);
  try {
    const fd = openSync(tmp, "wx", 0o600);
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const dot = name.lastIndexOf(".");
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    for (let n = 1; n <= 10_000; n++) {
      const path = join(real, n === 1 ? name : `${stem}-${n}${ext}`);
      if (claimName(tmp, path)) return path;
    }
    throw new Error(`${name} and every number after it is taken`);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

export interface Delivery {
  /** where the file was saved */
  path?: string;
  /** the bytes, for a library caller that asked */
  fileBytes?: Uint8Array;
  /** how to get the file, when it went nowhere */
  next?: string;
}

export const NOT_SAVED =
  "the file was not saved: no directory for files was named. To get it, pass --files-dir <dir> on the CLI, or ask the user to start the MCP server or serve with --files-dir <dir> (API_ANYTHING_FILES_DIR sets either); then call again";

/** What an ok file answer's caller gets besides its `data`. Throws when the file cannot be written. */
export function deliver(data: unknown, o: { filesDir?: string; fileBytes?: boolean }): Delivery {
  const bytes = bytesOf(data);
  const path =
    bytes && o.filesDir !== undefined ? saveFile(o.filesDir, (data as { name: string }).name, bytes) : undefined;
  const back = bytes && o.fileBytes ? bytes : undefined;
  return {
    ...(path !== undefined ? { path } : {}),
    ...(back ? { fileBytes: back } : {}),
    ...(path === undefined && !back ? { next: NOT_SAVED } : {}),
  };
}
