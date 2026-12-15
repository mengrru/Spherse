import cp, { type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildSpawnTarget, killProcessTree } from "../../../node/run-command/spawn.js";

const isWindows = process.platform === "win32";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function killGroup(pgid: number | undefined): void {
  if (pgid === undefined) return;
  try {
    process.kill(-pgid, "SIGKILL");
  } catch {
    return;
  }
}

describe.skipIf(isWindows)("killProcessTree on unix", () => {
  let child: ChildProcess | undefined;
  let dir: string | undefined;

  const spawnStubborn = async (): Promise<ChildProcess> => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-stubborn-"));
    const marker = path.join(dir, "ready");
    const command = `trap '' TERM; touch "${marker}"; i=0; while [ $i -lt 60 ]; do sleep 1 & wait $!; i=$((i+1)); done`;
    const target = buildSpawnTarget(command, dir, process.platform, "");
    const proc = cp.spawn(target.file, target.args, { cwd: dir, detached: target.detached, stdio: "ignore" });
    child = proc;
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(marker)) {
      if (Date.now() > deadline) throw new Error("the stubborn shell never installed its trap");
      await sleep(20);
    }
    return proc;
  };

  afterEach(() => {
    killGroup(child?.pid);
    child = undefined;
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("sends SIGKILL to the process group when it outlives the grace period", async () => {
    child = await spawnStubborn();
    const closed = new Promise<[number | null, NodeJS.Signals | null]>((resolve) =>
      child!.once("close", (code, signal) => resolve([code, signal])),
    );

    killProcessTree(child, process.platform, 150);

    expect(await closed).toEqual([null, "SIGKILL"]);
  }, 10000);

  it("does not escalate once cancelled", async () => {
    child = await spawnStubborn();
    const pid = child.pid!;

    const cancel = killProcessTree(child, process.platform, 150);
    cancel!();
    await sleep(400);

    expect(() => process.kill(pid, 0)).not.toThrow();
  });

  it("does not schedule an escalation when the process group is already gone", async () => {
    child = await spawnStubborn();
    const pid = child.pid!;
    killGroup(pid);
    await sleep(100);

    expect(killProcessTree({ pid } as ChildProcess, process.platform, 10)).toBeUndefined();
  });

  it("schedules nothing for a process that never got a pid", () => {
    expect(killProcessTree({ pid: undefined } as ChildProcess, process.platform, 10)).toBeUndefined();
  });
});
