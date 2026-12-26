import { describe, expect, it } from "vitest";
import { ErrorEventCode, type ChatSessionEvent } from "@spherse/contracts";
import type { AssistantEntry, ErrorEntry, ToolResultEntry, UserEntry } from "./entry";
import { markRetrying, reconcileSessionReady, reduceLiveEvents } from "./entry-reducer";
import { createEntryState, type ChatEntryState } from "./entry-state";
import type { AgentEvent } from "./agent-event-parse";

function sessionEvent(event: object, clientId?: string): AgentEvent {
  return {
    type: "session_event",
    event: event as ChatSessionEvent,
    ...(clientId !== undefined ? { clientId } : {}),
  };
}

function assistantMessage(text: string, extra: Record<string, unknown> = {}) {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    ...extra,
  };
}

function stateWith(entries: ChatEntryState["entries"]): ChatEntryState {
  return { ...createEntryState(), entries };
}

function assistantEntry(overrides: Partial<AssistantEntry> = {}): AssistantEntry {
  return {
    kind: "assistant",
    id: "a1",
    text: "",
    toolCalls: [],
    ...overrides,
  };
}

describe("entry reducer", () => {
  it("streams an assistant message via assistant_stream and closes it on assistant/message and turn/end", () => {
    let state = createEntryState();
    state = reduceLiveEvents(state, [sessionEvent({ type: "turn/start", seq: 0, time: 1, data: {} })], 1);
    expect(state.streaming).toBe(true);
    expect(state.cursor).toBe(0);

    state = reduceLiveEvents(state, [{ type: "assistant_stream", streamId: "m1", text: "" }], 2);
    expect(state.entries).toHaveLength(1);
    const entryId = state.entries[0].id;
    expect(entryId).toBeTruthy();
    expect(state.entries[0].streamId).toBe("m1");
    expect(state.openStreamId).toBe(entryId);

    state = reduceLiveEvents(state, [{ type: "assistant_stream", streamId: "m1", text: "hello" }], 3);
    expect(state.entries[0]).toMatchObject({ kind: "assistant", text: "hello", streaming: true });

    const unchanged = reduceLiveEvents(state, [{ type: "assistant_stream", streamId: "m1", text: "hello" }], 3);
    expect(unchanged).toBe(state);

    state = reduceLiveEvents(state, [
      sessionEvent({
        type: "assistant/message",
        seq: 1,
        time: 10,
        data: { message: assistantMessage("hello", { timestamp: 10 }) },
      }),
    ], 4);

    expect(state.entries[0]).toMatchObject({
      kind: "assistant",
      id: entryId,
      streamId: "m1",
      seq: 1,
      text: "hello",
      streaming: false,
      time: 10,
    });
    expect(state.openStreamId).toBeNull();
    expect(state.ownerAssistantId).toBe(entryId);
    expect(state.cursor).toBe(1);

    state = reduceLiveEvents(state, [
      sessionEvent({ type: "turn/end", seq: 2, time: 11, data: { reason: "completed" } }),
    ], 5);
    expect(state.streaming).toBe(false);
    expect(state.ownerAssistantId).toBeNull();
    expect(state.cursor).toBe(2);
  });

  it("attaches tool_start, tool_update, and tool/result to the assistant message that owns them", () => {
    let state = createEntryState();
    state = reduceLiveEvents(state, [
      { type: "assistant_stream", streamId: "m1", text: "" },
      sessionEvent({
        type: "assistant/message",
        seq: 1,
        time: 2,
        data: { message: assistantMessage("", { stopReason: "toolUse" }) },
      }),
    ], 2);
    const assistantId = state.entries[0].id;

    state = reduceLiveEvents(state, [
      { type: "tool_start", toolCallId: "tc1", toolName: "run_command", args: { command: "ls" } },
      {
        type: "tool_update",
        toolCallId: "tc1",
        toolName: "run_command",
        args: { command: "ls" },
        partialResult: "partial",
      },
      sessionEvent({
        type: "tool/result",
        seq: 2,
        time: 5,
        data: {
          message: {
            role: "toolResult",
            toolCallId: "tc1",
            toolName: "run_command",
            content: [{ type: "text", text: "ok" }],
            details: { cardType: "command", command: "ls", stdout: "ok", status: "completed" },
            isError: false,
            timestamp: 5,
          },
        },
      }),
    ], 5);

    const assistant = state.entries[0] as AssistantEntry;
    expect(assistant.toolCalls).toEqual([{ toolCallId: "tc1", toolName: "run_command", args: { command: "ls" } }]);
    const result = state.entries.find((entry) => entry.kind === "tool-result") as ToolResultEntry;
    expect(result).toMatchObject({
      id: "t:tc1",
      seq: 2,
      ownerId: assistantId,
      toolCallId: "tc1",
      toolName: "run_command",
      partialResult: "partial",
      result: "ok",
      details: { cardType: "command", command: "ls", stdout: "ok", status: "completed" },
      isError: false,
      time: 5,
    });
  });

  it("creates a transient assistant owner on tool_start when no assistant exists yet", () => {
    const state = reduceLiveEvents(createEntryState(), [
      { type: "tool_start", toolCallId: "tc9", toolName: "read_file", args: { path: "a" } },
    ], 1);
    expect(state.entries).toHaveLength(2);
    const assistant = state.entries[0] as AssistantEntry;
    const result = state.entries[1] as ToolResultEntry;
    expect(assistant.kind).toBe("assistant");
    expect(assistant.toolCalls).toEqual([{ toolCallId: "tc9", toolName: "read_file", args: { path: "a" } }]);
    expect(result).toMatchObject({
      kind: "tool-result",
      toolCallId: "tc9",
      ownerId: assistant.id,
      toolName: "read_file",
    });
  });

  it("creates a tool result entry from tool/result without prior ephemeral tool events", () => {
    const state = reduceLiveEvents(createEntryState(), [
      sessionEvent({
        type: "assistant/message",
        seq: 1,
        time: 1,
        data: {
          message: {
            role: "assistant",
            content: [
              { type: "text", text: "calling" },
              { type: "toolCall", id: "tc1", name: "read_file", arguments: { path: "a" } },
            ],
            timestamp: 1,
          },
        },
      }),
      sessionEvent({
        type: "tool/result",
        seq: 2,
        time: 2,
        data: {
          message: {
            role: "toolResult",
            toolCallId: "tc1",
            toolName: "read_file",
            content: [{ type: "text", text: "data" }],
            isError: false,
            timestamp: 2,
          },
        },
      }),
    ], 3);

    expect(state.entries[0]).toMatchObject({
      kind: "assistant",
      text: "calling",
      toolCalls: [{ toolCallId: "tc1", toolName: "read_file", args: { path: "a" } }],
    });
    const result = state.entries.find((entry) => entry.kind === "tool-result") as ToolResultEntry;
    expect(result).toMatchObject({
      id: "e2",
      seq: 2,
      toolCallId: "tc1",
      toolName: "read_file",
      result: "data",
      isError: false,
      ownerId: state.entries[0].id,
    });
    expect(state.cursor).toBe(2);
  });

  it("marks an assistant message with stopReason error as a turn error", () => {
    let state = createEntryState();
    state = reduceLiveEvents(state, [
      { type: "assistant_stream", streamId: "m1", text: "" },
      sessionEvent({
        type: "assistant/message",
        seq: 1,
        time: 2,
        data: { message: assistantMessage("", { stopReason: "error", errorMessage: "unauthorized" }) },
      }),
    ], 2);
    const assistant = state.entries[0] as AssistantEntry;
    expect(assistant.error).toEqual({ message: "unauthorized", code: ErrorEventCode.Auth });
    expect(assistant.streaming).toBe(false);
  });

  it("attaches error events to an open assistant window", () => {
    let state = createEntryState();
    state = reduceLiveEvents(state, [{ type: "assistant_stream", streamId: "m1", text: "" }], 1);
    state = reduceLiveEvents(state, [{ type: "error", message: "boom", code: ErrorEventCode.Permanent }], 2);
    const assistant = state.entries[0] as AssistantEntry;
    expect(assistant.error).toEqual({ message: "boom", code: ErrorEventCode.Permanent });
    expect(assistant.streaming).toBe(false);
    expect(state.openStreamId).toBeNull();
    expect(state.streaming).toBe(false);
  });

  it("appends a standalone error entry when no assistant window is open", () => {
    const state = reduceLiveEvents(createEntryState(), [{ type: "error", message: "nope" }], 1);
    const error = state.entries[0] as ErrorEntry;
    expect(error.kind).toBe("error");
    expect(error.message).toBe("nope");
  });

  it("settles a pending withdraw with the next error event", () => {
    let state = stateWith([assistantEntry({ id: "a1", error: { message: "old" } })]);
    state = { ...state, pendingWithdraw: true };
    state = reduceLiveEvents(state, [{ type: "error", message: "withdraw failed" }], 1);
    expect(state.pendingWithdraw).toBe(false);
    const error = state.entries[state.entries.length - 1] as ErrorEntry;
    expect(error.retrySuppressed).toBe(true);
  });

  it("clears pending withdraw on turn/withdrawn and truncates the withdrawn seq interval", () => {
    const user: UserEntry = { kind: "user", id: "e0", seq: 0, text: "q1" };
    const answer = assistantEntry({ id: "e1", seq: 1, text: "a1" });
    const second: UserEntry = { kind: "user", id: "e2", seq: 2, text: "q2" };
    const trailing = assistantEntry({ id: "e3", seq: 3, text: "a2" });
    let state = stateWith([user, answer, second, trailing]);
    state = { ...state, pendingWithdraw: true, openStreamId: "e3", ownerAssistantId: "e3" };
    state = reduceLiveEvents(state, [
      sessionEvent({ type: "turn/withdrawn", seq: 4, time: 1, data: { seq: 2 } }),
    ], 1);
    expect(state.entries.map((entry) => entry.id)).toEqual(["e0", "e1"]);
    expect(state.pendingWithdraw).toBe(false);
    expect(state.openStreamId).toBeNull();
    expect(state.ownerAssistantId).toBeNull();
    expect(state.cursor).toBe(4);
  });

  it("tracks approval and question controls including aborted resolution", () => {
    let state = createEntryState();
    state = reduceLiveEvents(state, [
      { type: "tool_start", toolCallId: "tc1", toolName: "run_command", args: { command: "rm" } },
      sessionEvent({
        type: "control/requested",
        seq: 1,
        time: 1,
        data: {
          requestId: "r1",
          kind: "approval",
          toolCallId: "tc1",
          toolName: "run_command",
          args: { command: "rm" },
        },
      }),
    ], 1);
    let result = state.entries.find((entry) => entry.kind === "tool-result") as ToolResultEntry;
    expect(result.control).toEqual({ requestId: "r1", kind: "approval", status: "pending", seq: 1 });

    state = reduceLiveEvents(state, [
      sessionEvent({
        type: "control/resolved",
        seq: 2,
        time: 2,
        data: {
          requestId: "r1",
          kind: "approval",
          approved: false,
          reason: "user aborted",
          aborted: true,
        },
      }),
    ], 2);
    result = state.entries.find((entry) => entry.kind === "tool-result") as ToolResultEntry;
    expect(result.control).toEqual({
      requestId: "r1",
      kind: "approval",
      status: "rejected",
      seq: 1,
      approved: false,
      reason: "user aborted",
      aborted: true,
    });

    state = reduceLiveEvents(state, [
      sessionEvent({
        type: "control/requested",
        seq: 3,
        time: 3,
        data: {
          requestId: "q1",
          kind: "question",
          toolCallId: "tc2",
          toolName: "ask_user",
          args: { question: "continue?" },
        },
      }),
      sessionEvent({
        type: "control/resolved",
        seq: 4,
        time: 4,
        data: {
          requestId: "q1",
          kind: "question",
          timedOut: false,
          aborted: true,
        },
      }),
    ], 4);
    const questionResult = state.entries.find(
      (entry) => entry.kind === "tool-result" && entry.toolCallId === "tc2",
    ) as ToolResultEntry;
    expect(questionResult.control).toEqual({
      requestId: "q1",
      kind: "question",
      status: "answered",
      seq: 3,
      timedOut: false,
      aborted: true,
    });
  });

  it("clears pending controls when turn/end arrives", () => {
    let state = createEntryState();
    state = reduceLiveEvents(state, [
      { type: "tool_start", toolCallId: "tc1", toolName: "ask_user", args: { question: "why" } },
      sessionEvent({
        type: "control/requested",
        seq: 1,
        time: 1,
        data: {
          requestId: "q1",
          kind: "question",
          toolCallId: "tc1",
          toolName: "ask_user",
          args: { question: "why" },
        },
      }),
      sessionEvent({ type: "turn/end", seq: 2, time: 2, data: { reason: "aborted" } }),
    ], 2);
    const result = state.entries.find((entry) => entry.kind === "tool-result") as ToolResultEntry;
    expect(result.control).toBeUndefined();
    expect(state.streaming).toBe(false);
  });

  it("markRetrying clears the error on the last assistant entry and sets streaming", () => {
    const state = stateWith([
      { kind: "user", id: "u1", text: "hi" },
      assistantEntry({ id: "a1", text: "", error: { message: "boom", code: ErrorEventCode.Transient } }),
    ]);
    const retried = markRetrying(state);
    expect(retried.entries[1]).toMatchObject({ kind: "assistant", id: "a1", streaming: true });
    expect((retried.entries[1] as AssistantEntry).error).toBeUndefined();
    expect(markRetrying(retried)).toBe(retried);
  });

  it("settles the optimistic user entry with the echoed seq and clientId", () => {
    const optimistic: UserEntry = { kind: "user", id: "c1", clientId: "c1", text: "hi", optimistic: true };
    let state = stateWith([optimistic]);
    state = reduceLiveEvents(state, [
      sessionEvent(
        { type: "user/message", seq: 4, time: 9, data: { message: { role: "user", content: "hi", timestamp: 9 } } },
        "c1",
      ),
    ], 10);

    expect(state.entries).toHaveLength(1);
    expect(state.entries[0]).toMatchObject({ kind: "user", id: "c1", seq: 4, text: "hi", time: 9 });
    expect((state.entries[0] as UserEntry).optimistic).toBeUndefined();
    expect(state.cursor).toBe(4);
  });

  it("creates a triggered user entry and does not settle a local optimistic entry with matching text", () => {
    const optimistic: UserEntry = { kind: "user", id: "c1", clientId: "c1", text: "report", optimistic: true };
    let state = stateWith([optimistic]);
    state = reduceLiveEvents(state, [
      sessionEvent({
        type: "user/message",
        seq: 0,
        time: 1,
        data: {
          message: { role: "user", content: "report" },
          source: "triggered",
          triggerName: "cron",
        },
      }),
    ], 1);

    expect(state.entries).toHaveLength(2);
    expect(state.entries[0]).toMatchObject({ id: "c1", optimistic: true });
    expect(state.entries[1]).toMatchObject({
      kind: "user",
      id: "e0",
      seq: 0,
      text: "report",
      triggered: true,
      triggerName: "cron",
    });
    expect(state.cursor).toBe(0);
  });

  it("does not settle a local optimistic entry with another client's echo even when text matches", () => {
    const optimistic: UserEntry = { kind: "user", id: "c1", clientId: "c1", text: "same", optimistic: true };
    let state = stateWith([optimistic]);
    state = reduceLiveEvents(state, [
      sessionEvent(
        { type: "user/message", seq: 5, time: 1, data: { message: { role: "user", content: "same" } } },
        "c2",
      ),
    ], 1);

    expect(state.entries).toHaveLength(2);
    expect(state.entries[0]).toMatchObject({ id: "c1", optimistic: true });
    expect(state.entries[1]).toMatchObject({ kind: "user", id: "e5", seq: 5, clientId: "c2" });
  });

  it("is idempotent for repeated user/message events", () => {
    const echo = sessionEvent({
      type: "user/message",
      seq: 4,
      time: 1,
      data: { message: { role: "user", content: "hi" } },
    });
    let state = reduceLiveEvents(createEntryState(), [echo], 1);
    const once = state;
    state = reduceLiveEvents(state, [echo], 2);
    expect(state).toBe(once);
  });

  it("drops the transient window when the persisted assistant seq already exists", () => {
    let state = createEntryState();
    state = reduceLiveEvents(state, [{ type: "assistant_stream", streamId: "m1", text: "partial" }], 1);
    state = { ...state, entries: [...state.entries, assistantEntry({ id: "e7", seq: 7, text: "done" })] };

    state = reduceLiveEvents(state, [
      sessionEvent({
        type: "assistant/message",
        seq: 7,
        time: 3,
        data: { message: assistantMessage("done") },
      }),
    ], 3);

    expect(state.entries.map((entry) => entry.id)).toEqual(["e7"]);
    expect(state.openStreamId).toBeNull();
    expect(state.cursor).toBe(7);
  });

  it("does not overwrite a completed entry when a later turn reuses the same streamId", () => {
    let state = createEntryState();
    state = reduceLiveEvents(state, [
      sessionEvent({ type: "turn/start", seq: 0, time: 1, data: {} }),
      { type: "assistant_stream", streamId: "s1", text: "" },
      sessionEvent({
        type: "assistant/message",
        seq: 1,
        time: 1,
        data: { message: assistantMessage("first", { timestamp: 1 }) },
      }),
      sessionEvent({ type: "turn/end", seq: 2, time: 1, data: { reason: "completed" } }),
    ], 1);

    state = reduceLiveEvents(state, [
      sessionEvent({ type: "turn/start", seq: 3, time: 2, data: {} }),
      { type: "assistant_stream", streamId: "s1", text: "second" },
    ], 2);

    expect(state.entries).toHaveLength(2);
    expect(state.entries[0]).toMatchObject({ seq: 1, text: "first", streaming: false });
    expect(state.entries[1]).toMatchObject({ streamId: "s1", text: "second", streaming: true });
    expect(state.entries[1].id).not.toBe(state.entries[0].id);
    expect(state.openStreamId).toBe(state.entries[1].id);

    const secondId = state.entries[1].id;
    state = reduceLiveEvents(state, [
      sessionEvent({
        type: "assistant/message",
        seq: 4,
        time: 2,
        data: { message: assistantMessage("second final", { timestamp: 2 }) },
      }),
      sessionEvent({ type: "turn/end", seq: 5, time: 2, data: { reason: "completed" } }),
    ], 2);

    expect(state.entries).toHaveLength(2);
    expect(state.entries[1]).toMatchObject({
      id: secondId,
      seq: 4,
      text: "second final",
      streaming: false,
    });
    expect(state.entries.filter((entry) => entry.kind === "assistant" && entry.streaming)).toHaveLength(0);
    expect(state.openStreamId).toBeNull();
  });

  it("removes abandoned seqs on turn/retried and allows the next stream to start cleanly", () => {
    let state = createEntryState();
    state = reduceLiveEvents(state, [
      sessionEvent({ type: "user/message", seq: 1, time: 1, data: { message: { role: "user", content: "q" } } }),
      { type: "assistant_stream", streamId: "m1", text: "" },
      sessionEvent({
        type: "assistant/message",
        seq: 2,
        time: 2,
        data: { message: assistantMessage("failed", { stopReason: "error", errorMessage: "boom" }) },
      }),
      sessionEvent({
        type: "tool/result",
        seq: 3,
        time: 3,
        data: { message: { role: "toolResult", toolCallId: "tc1", content: [] } },
      }),
    ], 3);

    state = reduceLiveEvents(state, [
      sessionEvent({ type: "turn/retried", seq: 5, time: 5, data: { abandonedSeqs: [2, 3] } }),
    ], 5);

    expect(state.entries.map((entry) => entry.id)).toEqual(["e1"]);
    expect(state.cursor).toBe(5);
    expect(state.openStreamId).toBeNull();
    expect(state.ownerAssistantId).toBeNull();

    state = reduceLiveEvents(state, [{ type: "assistant_stream", streamId: "s1", text: "streaming" }], 6);
    expect(state.entries).toHaveLength(2);
    expect(state.entries[1]).toMatchObject({ streamId: "s1", text: "streaming", streaming: true });
    expect(state.openStreamId).toBe(state.entries[1].id);
  });

  it("reconcileSessionReady advances cursor and updates running state", () => {
    const idle = createEntryState();
    const running = reconcileSessionReady(idle, 5, true);
    expect(running.cursor).toBe(5);
    expect(running.streaming).toBe(true);
    expect(reconcileSessionReady(running, 3, true)).toBe(running);

    let active = reduceLiveEvents(createEntryState(), [
      { type: "assistant_stream", streamId: "s1", text: "partial" },
      sessionEvent({
        type: "control/requested",
        seq: 2,
        time: 2,
        data: {
          requestId: "r1",
          kind: "approval",
          toolCallId: "tc1",
          toolName: "run_command",
          args: {},
        },
      }),
    ], 2);
    expect(active.streaming).toBe(true);

    const stopped = reconcileSessionReady(active, 6, false);
    expect(stopped.cursor).toBe(6);
    expect(stopped.streaming).toBe(false);
    expect(stopped.openStreamId).toBeNull();
    expect(stopped.ownerAssistantId).toBeNull();
    expect((stopped.entries[0] as AssistantEntry).streaming).toBe(false);
    expect((stopped.entries[1] as ToolResultEntry).control).toBeUndefined();
  });

  it("classifies missing error codes via fallback and keeps streaming active on SessionBusy", () => {
    const busyWhileStreaming = reduceLiveEvents(
      reduceLiveEvents(createEntryState(), [{ type: "assistant_stream", streamId: "s1", text: "working" }], 1),
      [{ type: "error", message: 'Session "s1" is already running' }],
      2,
    );
    expect(busyWhileStreaming.streaming).toBe(true);
    expect(busyWhileStreaming.openStreamId).not.toBeNull();
    expect(busyWhileStreaming.entries.at(-1)).toMatchObject({
      kind: "error",
      code: ErrorEventCode.SessionBusy,
    });

    const notFound = reduceLiveEvents(
      createEntryState(),
      [{ type: "error", message: "Session s1 not found" }],
      3,
    );
    expect(notFound.streaming).toBe(false);
    expect(notFound.entries[0]).toMatchObject({
      kind: "error",
      code: ErrorEventCode.SessionNotFound,
    });
  });
});
