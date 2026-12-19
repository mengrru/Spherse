import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  HeadTailStreamBuffer,
  createRunCommandTool,
  type CommandCardDetails,
} from "../../../node/run-command/tool.js";
import { clampTimeout, expandHome, resolveCommandCwd } from "../../../node/run-command/cwd.js";
import { buildSpawnTarget } from "../../../node/run-command/spawn.js";
import { AccessDeniedError } from "../../../errors.js";
import { cleanupDir, createTempProject } from "../../helpers.js";

const isWindows = process.platform === "win32";
const STUBBORN_COMMAND = `trap '' TERM; echo $$ > .pgid; i=0; while [ $i -lt 60 ]; do sleep 1 & wait $!; i=$((i+1)); done`;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function readPgid(projectRoot: string): Promise<number> {
  const file = path.join(projectRoot, ".pgid");
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const text = await fs.promises.readFile(file, "utf-8").catch(() => undefined);
    if (text) return Number(text.trim());
    await sleep(50);
  }
  throw new Error("the command did not report its process group");
}

async function waitForExit(pgid: number, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(-pgid, 0);
    } catch {
      return;
    }
    await sleep(50);
  }
  throw new Error(`process group ${pgid} is still alive`);
}

function killGroup(pgid: number | undefined): void {
  if (pgid === undefined) return;
  try {
    process.kill(-pgid, "SIGKILL");
  } catch {
    return;
  }
}

describe("clampTimeout", () => {
  it("returns the 60s default when timeout is omitted", () => {
    expect(clampTimeout(undefined)).toBe(60_000);
  });
  it("clamps values below the 1s minimum", () => {
    expect(clampTimeout(100)).toBe(1_000);
  });
  it("passes values between the old 10min cap and the new cap through unclamped", () => {
    expect(clampTimeout(600_001)).toBe(600_001);
  });
  it("clamps values above the 30min maximum", () => {
    expect(clampTimeout(1_800_001)).toBe(1_800_000);
    expect(clampTimeout(9_999_999)).toBe(1_800_000);
  });
});

describe("createRunCommandTool", () => {
  let projectRoot: string;
  let stubbornPgid: number | undefined;

  beforeEach(async () => {
    projectRoot = await createTempProject();
    stubbornPgid = undefined;
  });
  afterEach(async () => {
    killGroup(stubbornPgid);
    await cleanupDir(projectRoot);
  });

  it("captures stdout and exit code on success", async () => {
    const tool = createRunCommandTool(projectRoot);
    const result = await tool.execute("tc1", { command: "printf hello" }, undefined, undefined);
    const details = result.details as CommandCardDetails;
    expect(details.status).toBe("completed");
    expect(details.exitCode).toBe(0);
    expect(details.stdout).toBe("hello");
  });

  it("reports error status on non-zero exit with stderr", async () => {
    const tool = createRunCommandTool(projectRoot);
    const result = await tool.execute("tc1", { command: "echo oops 1>&2; exit 3" }, undefined, undefined);
    const details = result.details as CommandCardDetails;
    expect(details.status).toBe("error");
    expect(details.exitCode).toBe(3);
    expect(details.stderr).toContain("oops");
  });

  it("streams partial output via onUpdate", async () => {
    const tool = createRunCommandTool(projectRoot);
    const onUpdate = vi.fn();
    await tool.execute("tc1", { command: "echo line1; echo line2" }, undefined, onUpdate);
    expect(onUpdate.mock.calls.length).toBeGreaterThan(0);
    const lastPartial = onUpdate.mock.calls[onUpdate.mock.calls.length - 1][0].details as CommandCardDetails;
    expect(lastPartial.status).toBe("running");
  });

  it("kills the process on timeout and marks timedOut", async () => {
    const tool = createRunCommandTool(projectRoot);
    const result = await tool.execute("tc1", { command: "sleep 5", timeout_ms: 150 }, undefined, undefined);
    const details = result.details as CommandCardDetails;
    expect(details.status).toBe("error");
    expect(details.timedOut).toBe(true);
  }, 5000);

  it("kills the process when abort signal fires mid-run", async () => {
    const tool = createRunCommandTool(projectRoot);
    const controller = new AbortController();
    const promise = tool.execute("tc1", { command: "sleep 5", timeout_ms: 10000 }, controller.signal, undefined);
    setTimeout(() => controller.abort(), 150);
    const result = await promise;
    const details = result.details as CommandCardDetails;
    expect(details.status).toBe("error");
  }, 5000);

  it("rejects cwd outside the allowed roots", async () => {
    const tool = createRunCommandTool(projectRoot);
    await expect(
      tool.execute("tc1", { command: "echo hi", cwd: "/" }, undefined, undefined),
    ).rejects.toThrow();
  });

  it("uses project-relative cwd", async () => {
    const tool = createRunCommandTool(projectRoot);
    const result = await tool.execute("tc1", { command: "pwd" }, undefined, undefined);
    const details = result.details as CommandCardDetails;
    expect(details.cwd).toBe(".");
    expect((result.content[0] as { text: string }).text).toContain(projectRoot);
  });

  it("runs in user home with cwd ~", async () => {
    const tool = createRunCommandTool(projectRoot);
    const result = await tool.execute("tc1", { command: "pwd", cwd: "~" }, undefined, undefined);
    const details = result.details as CommandCardDetails;
    expect(details.cwd).toBe("~");
    expect(details.status).toBe("completed");
    expect(details.stdout).toContain(os.homedir());
  });

  it("preserves head and tail (including trailing errors) and marks truncated when output exceeds maxOutputChars", async () => {
    const tool = createRunCommandTool(projectRoot, { maxOutputChars: 400 });
    const result = await tool.execute(
      "tc1",
      {
        command:
          'node -e \'console.log("START_HEADER"); for (let i = 0; i < 200; i++) console.log("middle-line-" + i); console.log("FINAL_ERROR_TAIL");\'',
      },
      undefined,
      undefined,
    );
    const details = result.details as CommandCardDetails;
    const text = (result.content[0] as { text: string }).text;
    expect(details.stdout).toContain("START_HEADER");
    expect(details.stdout).toContain("FINAL_ERROR_TAIL");
    expect(details.stdout).toContain("chars omitted");
    expect(text).toContain("[output truncated]");
  });

  describe.skipIf(isWindows)("on unix", () => {
    it.each([
      ["TERM", "SIGTERM", 143],
      ["KILL", "SIGKILL", 137],
    ])("reports a command killed by SIG%s as an error instead of exit code 0", async (signalName, signal, exitCode) => {
      const tool = createRunCommandTool(projectRoot);
      const result = await tool.execute("tc1", { command: `kill -${signalName} $$` }, undefined, undefined);
      const details = result.details as CommandCardDetails;
      expect(details.status).toBe("error");
      expect(details.exitCode).toBe(exitCode);
      expect(details.signal).toBe(signal);
      expect(details.timedOut).toBeUndefined();
      expect((result.content[0] as { text: string }).text).toContain(`Exit code: ${exitCode} (terminated by ${signal})`);
    });

    it("escalates to SIGKILL when a timed-out process group ignores SIGTERM", async () => {
      const tool = createRunCommandTool(projectRoot, { killGraceMs: 300 });

      const result = await tool.execute("tc1", { command: STUBBORN_COMMAND, timeout_ms: 1000 }, undefined, undefined);

      expect((result.details as CommandCardDetails).timedOut).toBe(true);
      stubbornPgid = await readPgid(projectRoot);
      await waitForExit(stubbornPgid);
    }, 15000);

    it("escalates to SIGKILL when an aborted process group ignores SIGTERM", async () => {
      const tool = createRunCommandTool(projectRoot, { killGraceMs: 300 });
      const controller = new AbortController();
      const run = tool.execute("tc1", { command: STUBBORN_COMMAND, timeout_ms: 10000 }, controller.signal, undefined);
      stubbornPgid = await readPgid(projectRoot);

      controller.abort();
      const result = await run;

      expect((result.details as CommandCardDetails).aborted).toBe(true);
      await waitForExit(stubbornPgid);
    }, 15000);
  });
});

describe("expandHome", () => {
  const home = path.join(os.tmpdir(), "wb-fake-home");

  it("expands ~ to home", () => {
    expect(expandHome("~", home)).toBe(home);
  });

  it("expands ~/x to a path inside home", () => {
    expect(expandHome("~/x", home)).toBe(path.join(home, "x"));
  });

  it("expands tilde-backslash form to home", () => {
    expect(expandHome("~\\", home)).toBe(path.join(home, ""));
  });

  it("leaves ~other and plain strings unchanged", () => {
    expect(expandHome("~other/x", home)).toBe("~other/x");
    expect(expandHome("src", home)).toBe("src");
    expect(expandHome("some/file", home)).toBe("some/file");
  });
});

describe("resolveCommandCwd", () => {
  const home = path.join(os.tmpdir(), "wb-fake-home");
  let projectRoot: string;

  beforeEach(async () => {
    projectRoot = await createTempProject();
  });
  afterEach(async () => {
    await cleanupDir(projectRoot);
  });

  it("resolves . and relative paths against projectRoot", () => {
    expect(resolveCommandCwd(projectRoot, ".", home)).toBe(path.resolve(projectRoot));
    expect(resolveCommandCwd(projectRoot, "src", home)).toBe(path.resolve(projectRoot, "src"));
  });

  it("expands ~ and ~/... to home", () => {
    expect(resolveCommandCwd(projectRoot, "~", home)).toBe(home);
    expect(resolveCommandCwd(projectRoot, "~/Documents", home)).toBe(path.join(home, "Documents"));
  });

  it("resolves ~/ exactly to home", () => {
    expect(resolveCommandCwd(projectRoot, "~/", home)).toBe(home);
  });

  it("resolves empty string to projectRoot", () => {
    expect(resolveCommandCwd(projectRoot, "", home)).toBe(path.resolve(projectRoot));
  });

  it("treats ~other literally, resolving against projectRoot", () => {
    const resolved = resolveCommandCwd(projectRoot, "~other/x", home);
    expect(resolved).toBe(path.resolve(projectRoot, "~other/x"));
  });

  it("allows absolute paths inside home", () => {
    const docs = path.join(home, "Documents");
    expect(resolveCommandCwd(projectRoot, docs, home)).toBe(docs);
  });

  it("allows absolute paths inside projectRoot", () => {
    const nested = path.join(projectRoot, "src");
    expect(resolveCommandCwd(projectRoot, nested, home)).toBe(path.resolve(nested));
  });

  it("rejects absolute paths outside both roots", () => {
    expect(() => resolveCommandCwd(projectRoot, path.resolve("/"), home)).toThrow(AccessDeniedError);
    const outside = path.join(os.tmpdir(), "wb-outside-root");
    expect(() => resolveCommandCwd(projectRoot, outside, home)).toThrow(AccessDeniedError);
  });

  it("allows relative paths escaping projectRoot into home", () => {
    const rel = path.relative(projectRoot, path.join(home, "docs"));
    expect(resolveCommandCwd(projectRoot, rel, home)).toBe(path.join(home, "docs"));
  });

  it("rejects relative paths escaping both roots", () => {
    expect(() => resolveCommandCwd(projectRoot, "../outside", home)).toThrow(AccessDeniedError);
  });
});

describe("buildSpawnTarget", () => {
  const command = "echo hi";
  it("uses sh -c on unix with detached process group", () => {
    const t = buildSpawnTarget(command, "/tmp", "darwin", "");
    expect(t.file).toBe("/bin/sh");
    expect(t.args).toEqual(["-c", command]);
    expect(t.detached).toBe(true);
  });
  it("uses PowerShell with -NoProfile -NonInteractive -Command on win32", () => {
    const t = buildSpawnTarget(command, "C:\\proj", "win32", "pwsh");
    expect(t.file).toBe("pwsh");
    expect(t.args).toEqual(["-NoProfile", "-NonInteractive", "-Command", command]);
    expect(t.detached).toBe(false);
  });
  it("falls back to detected windows shell name", () => {
    const t = buildSpawnTarget(command, "C:\\proj", "win32", "powershell");
    expect(t.file).toBe("powershell");
  });
});

describe("HeadTailStreamBuffer", () => {
  it("sets truncated immediately on the boundary chunk and retains head + rolling tail", () => {
    const buf = new HeadTailStreamBuffer(100);
    buf.append("HEAD_".padEnd(60, "h"));
    expect(buf.truncated).toBe(false);
    buf.append("MID_".padEnd(60, "m"));
    expect(buf.truncated).toBe(true);
    buf.append("TAIL_END");
    const rendered = buf.render();
    expect(rendered).toContain("HEAD_");
    expect(rendered).toContain("TAIL_END");
    expect(rendered).toContain("chars omitted");
  });
});
