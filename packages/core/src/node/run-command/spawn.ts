import cp from "node:child_process";
import type { ChildProcess } from "node:child_process";

export interface SpawnTarget {
  file: string;
  args: string[];
  detached: boolean;
}

export function buildSpawnTarget(command: string, _cwd: string, platform: string, winShell: string): SpawnTarget {
  if (platform === "win32") {
    return {
      file: winShell,
      args: ["-NoProfile", "-NonInteractive", "-Command", command],
      detached: false,
    };
  }
  return {
    file: "/bin/sh",
    args: ["-c", command],
    detached: true,
  };
}

let cachedWinShell: string | undefined;

export function resolveWindowsShell(): string {
  if (cachedWinShell !== undefined) return cachedWinShell;
  for (const candidate of ["pwsh", "powershell"]) {
    try {
      const r = cp.spawnSync(candidate, ["-NoProfile", "-NonInteractive", "-Command", "exit 0"], {
        shell: false,
        timeout: 5000,
      });
      if (r.status === 0) {
        cachedWinShell = candidate;
        return candidate;
      }
    } catch {
      continue;
    }
  }
  cachedWinShell = "powershell";
  return cachedWinShell;
}

export const KILL_GRACE_MS = 5_000;

export function killProcessTree(child: ChildProcess, platform: string, graceMs = KILL_GRACE_MS): () => void {
  const pid = child.pid;
  const noop = (): void => {};
  if (!pid) return noop;
  if (platform === "win32") {
    try {
      cp.spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      return noop;
    }
    return noop;
  }
  const killGroup = (signal: NodeJS.Signals): void => {
    try {
      process.kill(-pid, signal);
    } catch {
      return;
    }
  };
  killGroup("SIGTERM");
  const escalation = setTimeout(() => killGroup("SIGKILL"), graceMs);
  escalation.unref();
  return () => clearTimeout(escalation);
}
