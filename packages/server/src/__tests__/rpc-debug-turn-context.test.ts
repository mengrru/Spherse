import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeTestProject, openTestProject, type TestProject } from "./test-core.js";

const TEST_AGENT_PROFILE = `---
name: Test Agent
tools:
  - read_file
---

Test agent for contracts.`;

let tmpDir: string;
let project: TestProject;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spherse-rpc-debug-contract-"));
  project = await openTestProject(tmpDir, {
    projectName: "Contract",
    runConfig: { defaultModel: "openai/gpt-4o" },
  });
});

afterAll(async () => {
  await closeTestProject(project);
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function createSessionWithAgent(): Promise<string> {
  const agent = await project.handle.agents.create(
    `test-agent-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    TEST_AGENT_PROFILE,
  );
  return project.handle.sessions.createSession(agent.id);
}

describe("debug.turnContext against the real sessions service", () => {
  it("returns a contract-valid uncompacted snapshot from the real runtime", async () => {
    const sessionId = await createSessionWithAgent();
    const frame = await project.call("debug.turnContext", { sessionId });
    expect(frame).toMatchObject({ type: "result", ok: true });
    const snapshot = frame.data as { sessionId: string };
    expect(snapshot.sessionId).toBe(sessionId);
  });
});
