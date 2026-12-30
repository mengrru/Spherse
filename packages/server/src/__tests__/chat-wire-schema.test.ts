import { describe, expect, it } from "vitest";
import {
  parseChatServerEvent,
  parseChatSessionEvent,
} from "@spherse/contracts";

const userMessage = { role: "user", content: "hi", timestamp: 1 };
const assistantMessage = {
  role: "assistant",
  content: [{ type: "text", text: "hello" }],
  timestamp: 2,
};

const sessionEventSamples = [
  { type: "turn/start", seq: 0, time: 1, data: {} },
  { type: "turn/end", seq: 1, time: 1, data: { reason: "completed" } },
  { type: "turn/end", seq: 1, time: 1, data: { reason: "aborted" } },
  { type: "turn/end", seq: 1, time: 1, data: { reason: "error" } },
  { type: "user/message", seq: 2, time: 1, data: { message: userMessage } },
  {
    type: "user/message",
    seq: 2,
    time: 1,
    data: { message: userMessage, source: "triggered", triggerName: "t1" },
  },
  { type: "assistant/message", seq: 3, time: 1, data: { message: assistantMessage } },
  {
    type: "tool/result",
    seq: 4,
    time: 1,
    data: { message: { role: "toolResult", toolCallId: "tc1", toolName: "read_file", content: [], timestamp: 3 } },
  },
  {
    type: "compaction/applied",
    seq: 5,
    time: 1,
    data: { anchorSeq: 1, digestContent: "digest", excludedSeqs: [2, 3] },
  },
  {
    type: "compaction/applied",
    seq: 5,
    time: 1,
    data: {
      anchorSeq: 1,
      digestContent: "digest",
      excludedSeqs: [],
      digestSource: "llm",
    },
  },
  { type: "turn/retried", seq: 6, time: 1, data: { abandonedSeqs: [3, 4] } },
  { type: "turn/withdrawn", seq: 7, time: 1, data: { seq: 2 } },
  {
    type: "control/requested",
    seq: 8,
    time: 1,
    data: {
      requestId: "r1",
      kind: "approval",
      toolCallId: "tc1",
      toolName: "write_file",
      args: { path: "a" },
    },
  },
  {
    type: "control/requested",
    seq: 9,
    time: 1,
    data: {
      requestId: "r2",
      kind: "question",
      toolCallId: "tc2",
      toolName: "ask_user",
      args: { question: "q" },
    },
  },
  {
    type: "control/resolved",
    seq: 10,
    time: 1,
    data: { requestId: "r1", kind: "approval", approved: true },
  },
  {
    type: "control/resolved",
    seq: 11,
    time: 1,
    data: { requestId: "r2", kind: "question", answer: "a", timedOut: false },
  },
  {
    type: "control/resolved",
    seq: 12,
    time: 1,
    data: { requestId: "r3", kind: "approval", approved: false, aborted: true },
  },
];

const serverEventSamples = [
  { type: "session_ready", lastSeq: 9, replay: true, running: false },
  { type: "session_ready", lastSeq: -1, replay: true, running: true },
  { type: "replay_events", events: sessionEventSamples },
  { type: "replay_done" },
  ...sessionEventSamples.map((event) => ({ type: "session_event", event })),
  {
    type: "session_event",
    event: { type: "user/message", seq: 2, time: 1, data: { message: userMessage } },
    clientId: "c1",
  },
  { type: "assistant_stream", streamId: "s1", text: "" },
  { type: "assistant_stream", streamId: "s1", text: "hello" },
  { type: "tool_start", toolCallId: "tc1", toolName: "read_file", args: { path: "a" } },
  {
    type: "tool_update",
    toolCallId: "tc1",
    toolName: "read_file",
    args: { path: "a" },
    partialResult: { text: "..." },
  },
  { type: "error", message: "boom" },
  { type: "error", message: "boom", code: "TRANSIENT" },
];

describe("chat wire schema", () => {
  it("accepts every session event variant", () => {
    for (const sample of sessionEventSamples) {
      expect(() => parseChatSessionEvent(sample)).not.toThrow();
    }
  });

  it("accepts every server event variant the hub can emit", () => {
    for (const sample of serverEventSamples) {
      expect(() => parseChatServerEvent(sample)).not.toThrow();
    }
  });

  it("rejects malformed session events", () => {
    expect(() => parseChatSessionEvent({ type: "turn/retried", seq: 1, time: 1 })).toThrow();
    expect(() =>
      parseChatSessionEvent({ type: "turn/end", seq: 1, time: 1, data: { reason: "nope" } }),
    ).toThrow();
    expect(() => parseChatSessionEvent({ type: "unknown", seq: 1, time: 1, data: {} })).toThrow();
  });

  it("rejects malformed and removed legacy server events", () => {
    expect(() => parseChatServerEvent({ type: "session_event" })).toThrow();
    expect(() =>
      parseChatServerEvent({ type: "session_ready", lastSeq: "x", replay: true, running: false }),
    ).toThrow();
    expect(() =>
      parseChatServerEvent({ type: "session_ready", lastSeq: 1, replay: true }),
    ).toThrow();
    expect(() => parseChatServerEvent({ type: "run_status", active: true })).toThrow();
    expect(() =>
      parseChatServerEvent({ type: "user_message", seq: 1, message: userMessage }),
    ).toThrow();
    expect(() => parseChatServerEvent({ type: "definitely_not_an_event" })).toThrow();
  });

  it("rejects the removed legacy chat heartbeat variant (the rpc transport owns ping/pong)", () => {
    expect(() => parseChatServerEvent({ type: "pong" })).toThrow(/Invalid payload/);
  });
});
