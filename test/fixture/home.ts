/** A user's home folder for a test, on every system: os.homedir() reads HOME, and USERPROFILE on Windows. */
import { rmSync } from "node:fs";

const NAMES = ["HOME", "USERPROFILE"] as const;

/** The environment of a process whose home folder is `dir`. */
export const homeEnv = (dir: string): Record<(typeof NAMES)[number], string> => ({ HOME: dir, USERPROFILE: dir });

/** Makes `dir` this process's home folder; the function returned puts the old one back. */
export function useHome(dir: string): () => void {
  const was = NAMES.map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, homeEnv(dir));
  return () => {
    for (const [name, value] of was) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

/** Removes a folder a test made. Windows keeps a file that was just closed locked for a moment: it is tried again. */
export const removeDir = (dir: string): void =>
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
