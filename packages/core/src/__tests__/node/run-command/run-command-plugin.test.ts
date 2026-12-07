import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { runCommandPlugin } from "../../../node/run-command-plugin.js";
import { assistantMessage, toolCallMessage } from "../../host/sessions-helpers.js";
import { openHarness, texts, toolNames, type Harness } from "../../host/plugins-helpers.js";

const PROFILE = `---
name: Runner
tools:
  - run_command
---

You run commands.`;

const YOLO_PROFILE = `---
name: Runner
yolo: true
tools:
  - run_command
---

You run commands.`;

const run = (id: string, command: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: "run_command",
  arguments: { command, ...extra },
});

const resultsOf = async (h: Harness, sessionId: string) =>
  ((await h.sessions().getSessionHistory(h.agentId, sessionId)) as AgentMessage[]).filter((message) => message.role === "toolResult") as Array<{
    toolName: string;
    isError?: boolean;
    content: unknown;
    details: Record<string, unknown>;
  }>;

describe("runCommandPlugin", () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    await harness?.close();
    harness = undefined;
  });

  const boot = async (profile: string = PROFILE) => {
    harness = await openHarness({ plugins: [runCommandPlugin], profile });
    const h = harness;
    const sessionId = await h.sessions().createSession(h.agentId);
    const runTurn = async (calls: ReturnType<typeof run>[], onEvent: (h: Harness, sessionId: string, event: unknown) => void = () => {}) => {
      h.stubs.scripted([toolCallMessage(calls), assistantMessage("done")]);
      await h.sessions().sendMessage(sessionId, "go", [], (event) => onEvent(h, sessionId, event));
    };
    return { h, root: h.opened.root, sessionId, runTurn };
  };

  const approveAll = (seen: unknown[]) => (h: Harness, sessionId: string, event: unknown) => {
    if ((event as { type?: string }).type === "control_request") {
      seen.push(event);
      h.sessions().resolveControlRequest(sessionId, (event as { requestId: string }).requestId, { approved: true });
    }
  };

  it("is a Node-only plugin that contributes run_command through agent/tools", async () => {
    const { h, sessionId } = await boot();

    expect(runCommandPlugin.name).toBe("run-command");
    expect(toolNames(h.sessions().getTurnContext(sessionId).tools)).toEqual(["run_command"]);
  });

  it("asks scope.approval with the proposed command and executes it only after approval", async () => {
    const { h, root, sessionId, runTurn } = await boot();
    const requests: Array<Record<string, unknown>> = [];

    await runTurn([run("tc-1", "printf hello > ran.txt; printf hello")], approveAll(requests));

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      type: "control_request",
      kind: "approval",
      toolCallId: "tc-1",
      toolName: "run_command",
      args: { command: "printf hello > ran.txt; printf hello" },
    });
    const [result] = await resultsOf(h, sessionId);
    expect(result.isError).toBe(false);
    expect(texts(result.content)).toContain("hello");
    expect(result.details).toMatchObject({ cardType: "command", status: "completed", exitCode: 0, stdout: "hello", cwd: "." });
    expect(fs.readFileSync(path.join(root, "ran.txt"), "utf-8")).toBe("hello");
  });

  it("returns the rejected result without spawning when the user declines", async () => {
    const { runTurn, ...rest } = await boot();
    const { h, root, sessionId } = rest;

    await runTurn([run("tc-1", "touch declined-ran.txt")], (current, id, event) => {
      if ((event as { type?: string }).type === "control_request") {
        current.sessions().resolveControlRequest(id, (event as { requestId: string }).requestId, { approved: false, reason: "nope" });
      }
    });

    const [result] = await resultsOf(h, sessionId);
    expect(texts(result.content)).toBe("Execution rejected by user: nope.");
    expect(result.details).toEqual({ rejected: true, reason: "nope" });
    expect(fs.existsSync(path.join(root, "declined-ran.txt"))).toBe(false);
  });

  it("does not ask for approval on a yolo agent", async () => {
    const { h, root, sessionId, runTurn } = await boot(YOLO_PROFILE);
    const requests: unknown[] = [];

    await runTurn([run("tc-1", "printf yolo > yolo-ran.txt")], approveAll(requests));

    expect(requests).toEqual([]);
    expect(fs.readFileSync(path.join(root, "yolo-ran.txt"), "utf-8")).toBe("yolo");
    const [result] = await resultsOf(h, sessionId);
    expect(result.details).toMatchObject({ status: "completed", exitCode: 0 });
  });

  it("reports a non-zero exit as an error result", async () => {
    const { h, sessionId, runTurn } = await boot();

    await runTurn([run("tc-1", "echo oops 1>&2; exit 3")], approveAll([]));

    const [result] = await resultsOf(h, sessionId);
    expect(result.details).toMatchObject({ status: "error", exitCode: 3 });
    expect(result.details.stderr).toContain("oops");
  });

  it("keeps run_command out of projects that do not load the plugin", async () => {
    harness = await openHarness({ plugins: [], profile: PROFILE });
    const sessionId = await harness.sessions().createSession(harness.agentId);

    expect(toolNames(harness.sessions().getTurnContext(sessionId).tools)).toEqual([]);
  });
});
