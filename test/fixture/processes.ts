/** The processes running on this machine, by command line: `ps` where there is one, PowerShell on Windows. */
import { execFileSync } from "node:child_process";

interface Process {
  pid: number;
  command: string;
}

function processes(): Process[] {
  if (process.platform === "win32") {
    const list = "@(Get-CimInstance Win32_Process | Select-Object ProcessId, CommandLine) | ConvertTo-Json -Compress";
    const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", list], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    });
    return (JSON.parse(out) as { ProcessId: number; CommandLine: string | null }[]).map((p) => ({
      pid: p.ProcessId,
      command: p.CommandLine ?? "",
    }));
  }
  return execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\n")
    .flatMap((l) => {
      const m = /^\s*(\d+)\s+(.*)$/.exec(l);
      return m ? [{ pid: Number(m[1]), command: m[2]! }] : [];
    });
}

/** The processes, this one apart, whose command line holds `text` (a test's own temporary directory). */
export const processesNaming = (text: string): Process[] =>
  processes().filter((p) => p.pid !== process.pid && p.command.includes(text));
