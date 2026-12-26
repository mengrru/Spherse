import { describe, expect, it } from "vitest";
import {
  EphemeralEventProjector,
  RunSnapshot,
  extractAssistantText,
  type AssistantStreamFrame,
  type ToolStartFrame,
  type ToolUpdateFrame,
} from "../../chat/chat-run-snapshot.js";

type CoreEvent = Parameters<EphemeralEventProjector["project"]>[0];

function coreEvent(value: Record<string, unknown>): CoreEvent {
  return value as unknown as CoreEvent;
}

const streamFrame = (streamId: string, text: string): AssistantStreamFrame => ({
  type: "assistant_stream",
  streamId,
  text,
});

const toolStart = (toolCallId: string, toolName = "read_file"): ToolStartFrame => ({
  type: "tool_start",
  toolCallId,
  toolName,
  args: {},
});

const toolUpdate = (
  toolCallId: string,
  partialResult: unknown,
  toolName = "read_file",
): ToolUpdateFrame => ({
  type: "tool_update",
  toolCallId,
  toolName,
  args: {},
  partialResult,
});

describe("extractAssistantText", () => {
  it("returns string content verbatim", () => {
    expect(extractAssistantText("plain text")).toBe("plain text");
  });

  it("concatenates text blocks and ignores non-text entries", () => {
    expect(
      extractAssistantText([
        { type: "thinking", thinking: "secret" },
        { type: "text", text: "hello " },
        null,
        { type: "toolCall", id: "tc1", name: "read_file" },
        { type: "text", text: "world" },
        { type: "text", text: 42 },
      ]),
    ).toBe("hello world");
  });

  it("returns empty string for unsupported values", () => {
    expect(extractAssistantText(undefined)).toBe("");
    expect(extractAssistantText(null)).toBe("");
    expect(extractAssistantText({ type: "text", text: "x" })).toBe("");
  });
});

describe("EphemeralEventProjector", () => {
  it("projects assistant message_start and message_update with a shared streamId", () => {
    const projector = new EphemeralEventProjector();

    expect(
      projector.project(coreEvent({ type: "message_start", message: { role: "assistant" } })),
    ).toEqual({ type: "assistant_stream", streamId: "s1", text: "" });
    expect(
      projector.project(
        coreEvent({
          type: "message_update",
          message: { role: "assistant", content: [{ type: "text", text: "hi" }] },
        }),
      ),
    ).toEqual({ type: "assistant_stream", streamId: "s1", text: "hi" });
    expect(
      projector.project(
        coreEvent({
          type: "message_update",
          message: { role: "assistant", content: "hi there" },
        }),
      ),
    ).toEqual({ type: "assistant_stream", streamId: "s1", text: "hi there" });
  });

  it("allocates a fresh streamId on message_update without message_start and after clearStream", () => {
    const projector = new EphemeralEventProjector();

    expect(
      projector.project(
        coreEvent({
          type: "message_update",
          message: { role: "assistant", content: [{ type: "text", text: "a" }] },
        }),
      ),
    ).toEqual({ type: "assistant_stream", streamId: "s1", text: "a" });

    projector.clearStream();
    expect(
      projector.project(
        coreEvent({
          type: "message_update",
          message: { role: "assistant", content: [{ type: "text", text: "b" }] },
        }),
      ),
    ).toEqual({ type: "assistant_stream", streamId: "s2", text: "b" });

    projector.reset();
    expect(
      projector.project(coreEvent({ type: "message_start", message: { role: "assistant" } })),
    ).toEqual({ type: "assistant_stream", streamId: "s1", text: "" });
  });

  it("ignores non-assistant messages and non-ephemeral lifecycle events", () => {
    const projector = new EphemeralEventProjector();

    expect(
      projector.project(coreEvent({ type: "message_start", message: { role: "user" } })),
    ).toBeUndefined();
    expect(
      projector.project(coreEvent({ type: "message_update", message: { role: "toolResult" } })),
    ).toBeUndefined();
    expect(projector.project(coreEvent({ type: "agent_start" }))).toBeUndefined();
    expect(projector.project(coreEvent({ type: "agent_end", messages: [] }))).toBeUndefined();
    expect(projector.project(coreEvent({ type: "turn_start" }))).toBeUndefined();
    expect(projector.project(coreEvent({ type: "message_end", message: { role: "assistant" } }))).toBeUndefined();
    expect(
      projector.project(
        coreEvent({ type: "tool_execution_end", toolCallId: "tc1", toolName: "read_file" }),
      ),
    ).toBeUndefined();
  });

  it("projects tool_execution_start and tool_execution_update and normalizes non-object args", () => {
    const projector = new EphemeralEventProjector();

    expect(
      projector.project(
        coreEvent({
          type: "tool_execution_start",
          toolCallId: "tc1",
          toolName: "read_file",
          args: { path: "a.md" },
        }),
      ),
    ).toEqual({
      type: "tool_start",
      toolCallId: "tc1",
      toolName: "read_file",
      args: { path: "a.md" },
    });

    expect(
      projector.project(
        coreEvent({
          type: "tool_execution_update",
          toolCallId: "tc1",
          toolName: "read_file",
          args: null,
          partialResult: { chunk: 1 },
        }),
      ),
    ).toEqual({
      type: "tool_update",
      toolCallId: "tc1",
      toolName: "read_file",
      args: {},
      partialResult: { chunk: 1 },
    });
  });
});

describe("RunSnapshot", () => {
  it("coalesces consecutive assistant_stream frames to the latest frame", () => {
    const snapshot = new RunSnapshot();
    snapshot.record(streamFrame("s1", ""));
    snapshot.record(streamFrame("s1", "a"));
    snapshot.record(streamFrame("s1", "ab"));

    expect(snapshot.inFlight).toEqual([streamFrame("s1", "ab")]);
  });

  it("clears the assistant stream independently of in-flight tools", () => {
    const snapshot = new RunSnapshot();
    snapshot.record(streamFrame("s1", "thinking"));
    snapshot.record(toolStart("tc1"));

    snapshot.clearAssistantStream();

    expect(snapshot.inFlight).toEqual([toolStart("tc1")]);
  });

  it("coalesces tool_start and tool_update per toolCallId and clears on clearTool", () => {
    const snapshot = new RunSnapshot();
    snapshot.record(toolStart("tc1"));
    snapshot.record(toolUpdate("tc1", "a"));
    snapshot.record(toolUpdate("tc1", "b"));

    expect(snapshot.inFlight).toEqual([toolUpdate("tc1", "b")]);

    snapshot.clearTool("tc1");

    expect(snapshot.inFlight).toEqual([]);
  });

  it("keeps interleaved tool calls independent and emits assistant_stream before tools", () => {
    const snapshot = new RunSnapshot();
    snapshot.record(toolStart("tc1"));
    snapshot.record(toolUpdate("tc1", "a"));
    snapshot.record(toolStart("tc2"));
    snapshot.record(toolUpdate("tc2", "b"));
    snapshot.record(streamFrame("s1", "working"));
    snapshot.record(toolUpdate("tc1", "c"));

    expect(snapshot.inFlight).toEqual([
      streamFrame("s1", "working"),
      toolUpdate("tc1", "c"),
      toolUpdate("tc2", "b"),
    ]);
  });

  it("reset clears assistant stream and all in-flight tools", () => {
    const snapshot = new RunSnapshot();
    snapshot.record(streamFrame("s1", "hello"));
    snapshot.record(toolStart("tc1"));

    snapshot.reset();

    expect(snapshot.inFlight).toEqual([]);
  });
});
