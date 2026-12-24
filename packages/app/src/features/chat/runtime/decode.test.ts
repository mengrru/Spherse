import { describe, expect, it, vi } from "vitest";
import { ErrorEventCode } from "@spherse/contracts";
import { decodeServerFrame } from "./decode";

describe("decodeServerFrame", () => {
  it("decodes ephemeral streaming, tool, and error frames", () => {
    expect(decodeServerFrame({ type: "assistant_stream", streamId: "m1", text: "hi" })).toEqual({
      kind: "event",
      event: { type: "assistant_stream", streamId: "m1", text: "hi" },
    });
    expect(
      decodeServerFrame({ type: "tool_start", toolCallId: "tc1", toolName: "read_file", args: { path: "a" } }),
    ).toEqual({
      kind: "event",
      event: { type: "tool_start", toolCallId: "tc1", toolName: "read_file", args: { path: "a" } },
    });
    expect(
      decodeServerFrame({
        type: "tool_update",
        toolCallId: "tc1",
        toolName: "read_file",
        args: { path: "a" },
        partialResult: "chunk",
      }),
    ).toEqual({
      kind: "event",
      event: {
        type: "tool_update",
        toolCallId: "tc1",
        toolName: "read_file",
        args: { path: "a" },
        partialResult: "chunk",
      },
    });
    expect(
      decodeServerFrame({ type: "error", message: "boom", code: ErrorEventCode.ModelNotConfigured }),
    ).toEqual({
      kind: "event",
      event: { type: "error", message: "boom", code: ErrorEventCode.ModelNotConfigured },
    });
  });

  it("classifies handshake and replay frames including running state", () => {
    expect(decodeServerFrame({ type: "session_ready", lastSeq: 7, replay: true, running: true })).toEqual({
      kind: "session-ready",
      lastSeq: 7,
      replay: true,
      running: true,
    });
    expect(decodeServerFrame({ type: "session_ready", lastSeq: 0, replay: false, running: false })).toEqual({
      kind: "session-ready",
      lastSeq: 0,
      replay: false,
      running: false,
    });
    expect(decodeServerFrame({
      type: "replay_events",
      events: [
        { type: "turn/start", seq: 1, time: 0, data: {} },
      ],
    })).toEqual({
      kind: "replay-events",
      events: [{ type: "turn/start", seq: 1, time: 0, data: {} }],
    });
    expect(decodeServerFrame({ type: "replay_done" })).toEqual({ kind: "replay-done" });
  });

  it("decodes session_event frames with optional clientId and control fields", () => {
    expect(decodeServerFrame({
      type: "session_event",
      clientId: "c1",
      event: {
        type: "user/message",
        seq: 4,
        time: 10,
        data: {
          message: { role: "user", content: "hi" },
          source: "triggered",
          triggerName: "cron",
        },
      },
    })).toEqual({
      kind: "event",
      event: {
        type: "session_event",
        clientId: "c1",
        event: {
          type: "user/message",
          seq: 4,
          time: 10,
          data: {
            message: { role: "user", content: "hi" },
            source: "triggered",
            triggerName: "cron",
          },
        },
      },
    });

    expect(decodeServerFrame({
      type: "session_event",
      event: {
        type: "control/resolved",
        seq: 5,
        time: 11,
        data: {
          requestId: "r1",
          kind: "approval",
          approved: false,
          aborted: true,
        },
      },
    })).toEqual({
      kind: "event",
      event: {
        type: "session_event",
        event: {
          type: "control/resolved",
          seq: 5,
          time: 11,
          data: {
            requestId: "r1",
            kind: "approval",
            approved: false,
            aborted: true,
          },
        },
      },
    });
  });

  it("skips unknown or malformed replay events instead of dropping the whole batch", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const frame = decodeServerFrame({
      type: "replay_events",
      events: [
        { type: "turn/start", seq: 1, time: 0, data: {} },
        { type: "control/requested", seq: 2, time: 1, data: { requestId: "r1" } },
        { type: "turn/end", seq: 3, time: 2, data: { reason: "completed" } },
      ],
    });

    expect(frame).toEqual({
      kind: "replay-events",
      events: [
        { type: "turn/start", seq: 1, time: 0, data: {} },
        { type: "turn/end", seq: 3, time: 2, data: { reason: "completed" } },
      ],
    });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("returns ignored and warns on invalid frames including session_ready missing running", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(decodeServerFrame({ type: "bogus" })).toEqual({ kind: "ignored" });
    expect(decodeServerFrame({ type: "session_ready", lastSeq: 1, replay: true })).toEqual({ kind: "ignored" });
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
