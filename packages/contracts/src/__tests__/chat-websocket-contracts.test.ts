import { describe, expect, it } from "vitest";
import {
  parseChatServerEvent,
  parseChatSessionEvent,
} from "../index.js";

describe("chat websocket contract", () => {
  it("accepts question control/requested session event and session_event wrapper", () => {
    const event = {
      type: "control/requested",
      seq: 5,
      time: 1000,
      data: {
        requestId: "req1",
        kind: "question",
        toolCallId: "call1",
        toolName: "ask_user",
        args: { question: "Which option?" },
      },
    };
    expect(parseChatSessionEvent(event)).toEqual(event);
    expect(parseChatServerEvent({ type: "session_event", event })).toEqual({
      type: "session_event",
      event,
    });
  });

  it("accepts question control/resolved session events with and without answer", () => {
    const answered = {
      type: "control/resolved",
      seq: 6,
      time: 1001,
      data: {
        requestId: "req1",
        kind: "question",
        answer: "the first one",
        timedOut: false,
      },
    };
    expect(parseChatSessionEvent(answered)).toEqual(answered);
    expect(parseChatServerEvent({ type: "session_event", event: answered })).toEqual({
      type: "session_event",
      event: answered,
    });

    const timedOut = {
      type: "control/resolved",
      seq: 7,
      time: 1002,
      data: {
        requestId: "req2",
        kind: "question",
        timedOut: true,
      },
    };
    expect(parseChatSessionEvent(timedOut)).toEqual(timedOut);
  });

  it("accepts approval control session events including aborted marker", () => {
    const request = {
      type: "control/requested",
      seq: 12,
      time: 2000,
      data: {
        requestId: "req3",
        kind: "approval",
        toolCallId: "call2",
        toolName: "run_command",
        args: { command: "ls" },
      },
    };
    expect(parseChatSessionEvent(request)).toEqual(request);

    const denied = {
      type: "control/resolved",
      seq: 13,
      time: 2001,
      data: {
        requestId: "req3",
        kind: "approval",
        approved: false,
        reason: "not allowed",
      },
    };
    expect(parseChatSessionEvent(denied)).toEqual(denied);

    const approvalAborted = {
      type: "control/resolved",
      seq: 14,
      time: 2002,
      data: {
        requestId: "req9",
        kind: "approval",
        approved: false,
        aborted: true,
      },
    };
    expect(parseChatSessionEvent(approvalAborted)).toEqual(approvalAborted);

    const questionAborted = {
      type: "control/resolved",
      seq: 15,
      time: 2003,
      data: {
        requestId: "req10",
        kind: "question",
        timedOut: false,
        aborted: true,
      },
    };
    expect(parseChatSessionEvent(questionAborted)).toEqual(questionAborted);
  });

  it("rejects malformed control session events", () => {
    expect(() =>
      parseChatSessionEvent({ type: "control/requested", seq: 5, time: 1 }),
    ).toThrow(/Invalid payload/);
    expect(() =>
      parseChatSessionEvent({
        type: "control/requested",
        seq: 5,
        time: 1,
        data: { requestId: "req1", kind: "question", toolCallId: "call1" },
      }),
    ).toThrow(/Invalid payload/);
    expect(() =>
      parseChatSessionEvent({
        type: "control/requested",
        seq: 5,
        time: 1,
        data: {
          requestId: "req1",
          kind: "unknown",
          toolCallId: "call1",
          toolName: "ask_user",
          args: {},
        },
      }),
    ).toThrow(/Invalid payload/);
    expect(() =>
      parseChatSessionEvent({
        type: "control/resolved",
        seq: 6,
        time: 1,
        data: { requestId: "req1", kind: "unknown" },
      }),
    ).toThrow(/Invalid payload/);
  });

  it("accepts turn/withdrawn session event and rejects malformed variants", () => {
    const event = { type: "turn/withdrawn", seq: 3, time: 1000, data: { seq: 2 } };
    expect(parseChatSessionEvent(event)).toEqual(event);
    expect(parseChatServerEvent({ type: "session_event", event })).toEqual({
      type: "session_event",
      event,
    });
    expect(() =>
      parseChatSessionEvent({ type: "turn/withdrawn", seq: 3, time: 1000, data: {} }),
    ).toThrow(/Invalid payload/);
    expect(() =>
      parseChatSessionEvent({ type: "turn/withdrawn", seq: 3, time: 1000, data: { seq: "2" } }),
    ).toThrow(/Invalid payload/);
  });

  it("accepts session_event with optional clientId and rejects malformed wrappers", () => {
    const userEvent = {
      type: "user/message",
      seq: 1,
      time: 100,
      data: { message: { role: "user", content: "hi" } },
    };
    expect(
      parseChatServerEvent({ type: "session_event", event: userEvent, clientId: "c1" }),
    ).toEqual({
      type: "session_event",
      event: userEvent,
      clientId: "c1",
    });
    expect(() =>
      parseChatServerEvent({ type: "session_event", event: userEvent, clientId: 123 }),
    ).toThrow(/Invalid payload/);
    expect(() =>
      parseChatServerEvent({ type: "session_event", event: { type: "unknown" } }),
    ).toThrow(/Invalid payload/);
  });

  it("validates session_ready running flag and ephemeral frames", () => {
    expect(
      parseChatServerEvent({ type: "session_ready", lastSeq: 4, replay: true, running: false }),
    ).toEqual({ type: "session_ready", lastSeq: 4, replay: true, running: false });
    expect(() =>
      parseChatServerEvent({ type: "session_ready", lastSeq: 4, replay: true }),
    ).toThrow(/Invalid payload/);

    const stream = { type: "assistant_stream", streamId: "s1", text: "hello" };
    expect(parseChatServerEvent(stream)).toEqual(stream);
    expect(() => parseChatServerEvent({ type: "assistant_stream", text: "hello" })).toThrow(
      /Invalid payload/,
    );

    const toolStart = {
      type: "tool_start",
      toolCallId: "tc1",
      toolName: "read_file",
      args: { path: "a.md" },
    };
    expect(parseChatServerEvent(toolStart)).toEqual(toolStart);

    const toolUpdate = {
      type: "tool_update",
      toolCallId: "tc1",
      toolName: "read_file",
      args: { path: "a.md" },
      partialResult: "chunk",
    };
    expect(parseChatServerEvent(toolUpdate)).toEqual(toolUpdate);
  });

  it("rejects removed legacy server event variants", () => {
    expect(() => parseChatServerEvent({ type: "run_status", active: true })).toThrow(
      /Invalid payload/,
    );
    expect(() => parseChatServerEvent({ type: "turn_withdrawn", seq: 3 })).toThrow(
      /Invalid payload/,
    );
    expect(() =>
      parseChatServerEvent({
        type: "control_request",
        requestId: "req1",
        kind: "question",
        toolCallId: "call1",
        toolName: "ask_user",
        args: {},
      }),
    ).toThrow(/Invalid payload/);
    expect(() =>
      parseChatServerEvent({
        type: "control_resolved",
        requestId: "req1",
        kind: "question",
        timedOut: true,
      }),
    ).toThrow(/Invalid payload/);
  });
});
