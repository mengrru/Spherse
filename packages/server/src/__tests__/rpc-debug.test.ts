import { beforeEach, describe, expect, it, vi } from "vitest";
import { debugGroup } from "@spherse/rpc/methods";
import { callMethod, mountProjectGroup, type DispatcherHarness } from "./rpc-test-support.js";

interface ResultFrame {
  type: string;
  id: number;
  ok: boolean;
  data?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

function turnContextSnapshot() {
  return {
    sessionId: "s1",
    capturedAt: "2024-01-01T00:00:00.000Z",
    systemPrompt: "p",
    messages: [],
    tools: [],
  };
}

function createSessions() {
  return {
    getTurnContext: vi.fn(() => turnContextSnapshot()),
    readSessionEventsAfter: vi.fn((): unknown[] => [
      { seq: 0, type: "user/message", time: 1, data: { message: { role: "user" } } },
      { seq: 1, type: "turn/start", time: 1, data: {} },
    ]),
  };
}

let harness: DispatcherHarness;
let sessions: ReturnType<typeof createSessions>;

beforeEach(async () => {
  sessions = createSessions();
  harness = await mountProjectGroup(debugGroup, { services: { sessions } });
});

describe("debug.sessionEvents", () => {
  it("returns the full event log for the session", async () => {
    const frame = (await callMethod(harness, "debug.sessionEvents", {
      projectId: "p1",
      agentId: "a1",
      sessionId: "s1",
    })) as ResultFrame;
    expect(frame).toMatchObject({ type: "result", ok: true });
    expect(frame.data).toEqual({
      sessionId: "s1",
      events: [
        { seq: 0, type: "user/message", time: 1, data: { message: { role: "user" } } },
        { seq: 1, type: "turn/start", time: 1, data: {} },
      ],
    });
    expect(sessions.readSessionEventsAfter).toHaveBeenCalledWith(
      "a1",
      "s1",
      -1,
      Number.MAX_SAFE_INTEGER,
    );
  });

  it("rejects a missing agentId with invalid params", async () => {
    const frame = (await callMethod(harness, "debug.sessionEvents", {
      projectId: "p1",
      sessionId: "s1",
    })) as ResultFrame;
    expect(frame).toMatchObject({ type: "result", ok: false, error: { code: -32602 } });
    expect(sessions.readSessionEventsAfter).not.toHaveBeenCalled();
  });

  it("passes compaction/applied events through unchanged", async () => {
    sessions.readSessionEventsAfter.mockReturnValue([
      {
        seq: 12,
        type: "compaction/applied",
        time: 1700000000000,
        data: { anchorSeq: 8, digestContent: "d", excludedSeqs: [9, 10, 11], digestSource: "llm" },
      },
    ]);
    const frame = (await callMethod(harness, "debug.sessionEvents", {
      projectId: "p1",
      agentId: "a1",
      sessionId: "s1",
    })) as ResultFrame;
    expect(frame).toMatchObject({ type: "result", ok: true });
    expect(frame.data).toEqual({
      sessionId: "s1",
      events: [
        {
          seq: 12,
          type: "compaction/applied",
          time: 1700000000000,
          data: { anchorSeq: 8, digestContent: "d", excludedSeqs: [9, 10, 11], digestSource: "llm" },
        },
      ],
    });
  });
});

describe("debug.turnContext", () => {
  it("returns the turn context snapshot without compaction metadata", async () => {
    const frame = (await callMethod(harness, "debug.turnContext", {
      projectId: "p1",
      sessionId: "s1",
    })) as ResultFrame;
    expect(frame).toMatchObject({ type: "result", ok: true });
    expect(frame.data).toMatchObject({ sessionId: "s1", systemPrompt: "p" });
  });
});
