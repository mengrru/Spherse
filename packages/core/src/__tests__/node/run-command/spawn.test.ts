import cp, { type ChildProcess } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { buildSpawnTarget, killProcessTree } from "../../../node/run-command/spawn.js";

const isWindows = process.platform === "win32";
const STUBBORN_COMMAND = `trap '' TERM; while :; do sleep 1 & wait $!; done`;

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

  const spawnStubborn = async (): Promise<ChildProcess> => {
    const target = buildSpawnTarget(STUBBORN_COMMAND, "/tmp", process.platform, "");
    const proc = cp.spawn(target.file, target.args, { detached: target.detached, stdio: "ignore" });
    await new Promise((resolve) => proc.once("spawn", resolve));
    await sleep(250);
    return proc;
  };

  afterEach(() => {
    killGroup(child?.pid);
    child = undefined;
  });

  it("sends SIGKILL to the process group when it outlives the grace period", async () => {
    child = await spawnStubborn();
    const closed = new Promise<(number | null)[]>((resolve) => child!.once("close", (...args) => resolve(args)));

    killProcessTree(child, process.platform, 150);

    expect(await closed).toEqual([null, "SIGKILL"]);
  }, 10000);

  it("does not escalate once cancelled", async () => {
    child = await spawnStubborn();
    const pid = child.pid!;

    killProcessTree(child, process.platform, 150)();
    await sleep(400);

    expect(() => process.kill(pid, 0)).not.toThrow();
  });

  it("is harmless for a process that never got a pid", () => {
    const cancel = killProcessTree({ pid: undefined } as ChildProcess, process.platform, 10);

    expect(() => cancel()).not.toThrow();
  });
});
