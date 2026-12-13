import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SessionEvent } from "@spherse/core";
import { closeTestProject, openTestProject, type TestProject } from "./test-core.js";

const AGENT_PROFILE = `---
name: Status Agent
tools:
  - read_file
---

Status contract agent.`;

describe("session status contract: real sessions service through the sessions.status rpc method", () => {
  let tmpDir: string;
  let project: TestProject;
  let agentId: string;
  let sessionId: string;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-status-contract-"));
    project = await openTestProject(tmpDir, { projectName: "Contract" });
    const agent = await project.handle.agents.create("status-agent", AGENT_PROFILE);
    agentId = agent.id;
    sessionId = await project.handle.sessions.createSession(agentId);

    const agentStore = project.handle.agents.get(agentId)!;
    const now = Date.now();
    const seeded: SessionEvent[] = [
      {
        type: "user/message",
        seq: 0,
        time: now,
        data: { message: { role: "user", content: "hi", timestamp: now } as never },
      },
      {
        type: "assistant/message",
        seq: 1,
        time: now,
        data: {
          message: {
            role: "assistant",
            content: [{ type: "text", text: "hello" }],
            usage: { input: 100, output: 40, cacheRead: 300, cacheWrite: 50, totalTokens: 490 },
            timestamp: now,
          } as never,
        },
      },
    ];
    agentStore.sessions.appendEvents(sessionId, seeded, 1);
    await project.handle.sessions.destroySession(sessionId);
  });

  afterAll(async () => {
    await closeTestProject(project);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns turn stats derived by the real service over persisted events", async () => {
    const frame = await project.call("sessions.status", {
      agentId,
      sessionId,
    });
    expect(frame).toMatchObject({ type: "result", ok: true });
    expect(frame.data).toEqual({
      currentTokens: 490,
      contextWindowLimit: null,
      cacheHitRate: 0.75,
      turnInputTokens: 100,
      turnCacheReadTokens: 300,
      turnCacheWriteTokens: 50,
      turnOutputTokens: 40,
      userMessageCount: 1,
      messageCount: 2,
      running: false,
    });
  });

  it("maps an unknown session to app error 100 without crashing", async () => {
    const frame = await project.call("sessions.status", {
      agentId,
      sessionId: "missing",
    });
    expect(frame).toMatchObject({ type: "result", ok: false, error: { code: 100 } });
  });
});
