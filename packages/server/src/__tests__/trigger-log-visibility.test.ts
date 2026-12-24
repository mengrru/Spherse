import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ModelCatalog, type Logger, type TriggerService } from "@spherse/core";
import { ChatSessionHub } from "@spherse/rpc/chat";
import { closeTestProject, openTestProject, type TestProject } from "./test-core.js";

const silentLogger: Logger = {
  level: "silent",
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  trace: () => {},
  fatal: () => {},
  child: () => silentLogger,
};

const TEST_AGENT_PROFILE = `---
name: Trigger Agent
tools:
  - read_file
---

Trigger log-visibility contract agent.`;

interface GatedResponse {
  response: () => Promise<unknown>;
  release: (message: unknown) => void;
}

function gatedResponse(): GatedResponse {
  let release!: (message: unknown) => void;
  const promise = new Promise<unknown>((resolve) => {
    release = resolve;
  });
  return { response: () => promise, release };
}

function assistant(content: Array<Record<string, unknown>>, stopReason: "stop" | "toolUse") {
  return {
    role: "assistant",
    content,
    api: "openai-completions",
    provider: "openai",
    model: "stub",
    usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15 },
    stopReason,
    timestamp: Date.now(),
  };
}

const responses: Array<() => Promise<unknown>> = [];
const streamFn = vi.fn(() => ({
  async *[Symbol.asyncIterator]() {},
  result: () => responses.shift()!(),
}));

describe("direct trigger run is visible through the session event log (log-derived visibility)", () => {
  let tmpDir: string;
  let project: TestProject;
  let triggers: TriggerService;
  let agentId: string;
  let sessionId: string;

  beforeAll(async () => {
    vi.spyOn(ModelCatalog.prototype, "resolveModelById").mockImplementation((modelId: string) => {
      const slashIdx = modelId.indexOf("/");
      return slashIdx >= 0
        ? { id: modelId.slice(slashIdx + 1), provider: modelId.slice(0, slashIdx) } as never
        : ({ id: modelId, provider: modelId } as never);
    });
    vi.spyOn(ModelCatalog.prototype, "getChatStreamFn").mockReturnValue(streamFn as never);

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-trigger-log-vis-"));
    fs.writeFileSync(path.join(tmpDir, "a.md"), "file content");
    project = await openTestProject(tmpDir, {
      projectName: "LogVis",
      runConfig: { defaultModel: "openai/gpt-4o" },
    });
    triggers = project.handle.ctx.get("triggers") as TriggerService;
    const agent = await project.handle.agents.create("trigger-agent", TEST_AGENT_PROFILE);
    agentId = agent.id;
    sessionId = await project.handle.sessions.createSession(agentId);
  });
  afterAll(async () => {
    await closeTestProject(project);
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  it("a subscriber attached to the session sees the trigger run: echo, turn boundaries, completed content", async () => {
    await project.handle.sessions.restoreSession(agentId, sessionId);
    const callsBefore = streamFn.mock.calls.length;
    const finalResponse = gatedResponse();
    responses.push(
      async () =>
        assistant(
          [
            { type: "text", text: "calling read_file" },
            { type: "toolCall", id: "tc-log-vis", name: "read_file", arguments: { path: "a.md" } },
          ],
          "toolUse",
        ),
      finalResponse.response,
    );

    const hub = new ChatSessionHub(silentLogger as never);
    const events: any[] = [];
    const attachment = hub.attach(project.handle.sessions, agentId, sessionId, (event) =>
      events.push(event),
    );
    await attachment.ready;
    expect(events).toEqual([
      { type: "session_ready", lastSeq: -1, replay: true, running: false },
    ]);
    events.length = 0;

    const entry = {
      id: "tr-log-vis",
      name: "log-vis-trigger",
      enabled: true,
      type: "event",
      eventName: "vis-evt",
      mode: "existing_session",
      targetSessionId: sessionId,
      message: "Hello {{payload}}",
      notify: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    } as never;
    await triggers.create(agentId, entry);
    await triggers.onUserEvent("vis-evt", "world");

    await vi.waitFor(() => {
      expect(events).toContainEqual({
        type: "session_event",
        event: expect.objectContaining({
          type: "user/message",
          data: expect.objectContaining({
            source: "triggered",
            triggerName: "log-vis-trigger",
          }),
        }),
      });
      expect(events).toContainEqual({
        type: "session_event",
        event: expect.objectContaining({ type: "turn/start" }),
      });
    });
    expect(
      events.findIndex((e) => e.type === "session_event" && e.event?.type === "user/message"),
    ).toBeLessThan(
      events.findIndex((e) => e.type === "session_event" && e.event?.type === "turn/start"),
    );

    await vi.waitFor(() => expect(streamFn.mock.calls.length).toBe(callsBefore + 2));
    finalResponse.release(assistant([{ type: "text", text: "done" }], "stop"));

    await vi.waitFor(() => {
      expect(events).toContainEqual({
        type: "session_event",
        event: expect.objectContaining({ type: "turn/end" }),
      });
    });
    expect(events).toContainEqual({
      type: "session_event",
      event: expect.objectContaining({
        type: "assistant/message",
        seq: expect.any(Number),
        data: { message: expect.objectContaining({ role: "assistant" }) },
      }),
    });
    expect(events).toContainEqual({
      type: "session_event",
      event: expect.objectContaining({
        type: "tool/result",
        seq: expect.any(Number),
        data: {
          message: expect.objectContaining({
            role: "toolResult",
            toolCallId: "tc-log-vis",
            content: [{ type: "text", text: "file content" }],
          }),
        },
      }),
    });
    const persisted = (
      await project.handle.sessions.readSessionEventsAfter(agentId, sessionId, -1, 1000)
    ).find((event) => event.type === "user/message");
    expect(persisted).toMatchObject({
      type: "user/message",
      data: { source: "triggered", triggerName: "log-vis-trigger" },
    });

    await vi.waitFor(async () => {
      const logs = await triggers.getRecentLogs(agentId, 20);
      expect(logs.some((l) => l.triggerId === "tr-log-vis" && l.status === "success")).toBe(true);
    });
    attachment.close();
  });
  it("attaching mid-run shows the derived active state and never destroys the session under a direct run", async () => {
    await project.handle.sessions.restoreSession(agentId, sessionId);
    const callsBefore = streamFn.mock.calls.length;
    const openResponse = gatedResponse();
    responses.push(openResponse.response);

    const hub = new ChatSessionHub(silentLogger as never);
    const entry = {
      id: "tr-mid-run",
      name: "mid-run-trigger",
      enabled: true,
      type: "event",
      eventName: "mid-evt",
      mode: "existing_session",
      targetSessionId: sessionId,
      message: "Mid {{payload}}",
      notify: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    } as never;
    await triggers.create(agentId, entry);
    await triggers.onUserEvent("mid-evt", "");
    await vi.waitFor(() => expect(streamFn.mock.calls.length).toBe(callsBefore + 1));

    const lateEvents: any[] = [];
    const attachment = hub.attach(project.handle.sessions, agentId, sessionId, (event) =>
      lateEvents.push(event),
    );
    await attachment.ready;
    expect(lateEvents).toContainEqual(
      expect.objectContaining({ type: "session_ready", running: true }),
    );
    attachment.close();
    await new Promise((r) => setTimeout(r, 20));
    expect(project.handle.sessions.hasActiveSession(sessionId)).toBe(true);

    const reattached: any[] = [];
    const reattachment = hub.attach(project.handle.sessions, agentId, sessionId, (event) =>
      reattached.push(event),
    );
    await reattachment.ready;
    expect(reattached).toContainEqual(
      expect.objectContaining({ type: "session_ready", running: true }),
    );

    openResponse.release(assistant([{ type: "text", text: "late" }], "stop"));
    await vi.waitFor(() => {
      expect(reattached).toContainEqual({
        type: "session_event",
        event: expect.objectContaining({ type: "turn/end" }),
      });
    });
    expect(reattached).toContainEqual({
      type: "session_event",
      event: expect.objectContaining({
        type: "assistant/message",
        seq: expect.any(Number),
        data: {
          message: expect.objectContaining({
            role: "assistant",
            content: [{ type: "text", text: "late" }],
          }),
        },
      }),
    });
  });
});
