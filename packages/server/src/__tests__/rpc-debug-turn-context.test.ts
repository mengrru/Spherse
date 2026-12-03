import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ProjectRuntime, SessionManager } from "@spherse/core";
import { debugMethods } from "@spherse/rpc/methods";
import { callMethod, createFakeProjectCtx, createRpcHarness, type RpcHarness } from "@spherse/rpc/testing";
import { closeTestProject, openTestProject, type TestProject } from "./test-core.js";

interface ResultFrame {
  type: string;
  id: number;
  ok: boolean;
  data?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const TEST_AGENT_PROFILE = `---
name: Test Agent
tools:
  - read_file
---

Test agent for contracts.`;

let tmpDir: string;
let project: TestProject;
let runtime: ProjectRuntime;
let harness: RpcHarness;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spherse-rpc-debug-contract-"));
  project = await openTestProject(tmpDir, {
    projectName: "Contract",
    runConfig: { defaultModel: "openai/gpt-4o" },
  });
  runtime = project.runtime;
  harness = createRpcHarness({
    methods: debugMethods,
    projectCtx: createFakeProjectCtx({
      sessionRuntime: {
        getTurnContext: (sessionId: string) => runtime.sessionRuntime.getTurnContext(sessionId),
      } as unknown as SessionManager,
    }),
  });
});

afterAll(async () => {
  await closeTestProject(project);
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function createSessionWithAgent(): Promise<string> {
  const agent = await runtime.projectManager.createAgent(
    `test-agent-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    TEST_AGENT_PROFILE,
  );
  return runtime.sessionRuntime.createSession(agent.id);
}

describe("debug.turnContext against the real SessionManager", () => {
  it("returns a contract-valid uncompacted snapshot from the real runtime", async () => {
    const sessionId = await createSessionWithAgent();
    const frame = (await callMethod(harness, "debug.turnContext", {
      projectId: "p1",
      sessionId,
    })) as ResultFrame;
    expect(frame).toMatchObject({ type: "result", ok: true });
    const snapshot = frame.data as { sessionId: string };
    expect(snapshot.sessionId).toBe(sessionId);
  });
});
