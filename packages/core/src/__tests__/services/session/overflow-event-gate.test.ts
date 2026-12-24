import { describe, expect, it } from "vitest";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import {
  MAX_OVERFLOW_RECOVERIES,
  OverflowEventGate,
} from "../../../services/session/overflow-recovery.js";

function assistantMsg(overrides: Partial<AssistantMessage> = {}): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text: "ok" }],
    api: "openai-completions",
    provider: "test",
    model: "test-model",
    usage: {
      input: 100,
      output: 20,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 120,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 1,
    ...overrides,
  };
}

function overflowError(errorMessage = "prompt is too long: 150000 tokens > 128000 maximum"): AssistantMessage {
  return assistantMsg({
    content: [],
    stopReason: "error",
    errorMessage,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  });
}

function createGate(options?: {
  contextWindow?: number | null;
  canRecover?: () => boolean;
  lastLoggedAssistantSeq?: () => number | undefined;
}) {
  const emitted: AgentEvent[] = [];
  const gate = new OverflowEventGate({
    emit: (event) => emitted.push(event),
    contextWindow: () => options?.contextWindow ?? 100_000,
    canRecover: options?.canRecover ?? (() => true),
    lastLoggedAssistantSeq: options?.lastLoggedAssistantSeq ?? (() => 42),
  });
  return { gate, emitted };
}

describe("OverflowEventGate", () => {
  it("suppresses pure overflow without emitting and replays all buffered events on demand", () => {
    const { gate, emitted } = createGate();
    const startMsg = assistantMsg({ content: [] });
    const errMsg = overflowError();

    gate.handleEvent({ type: "agent_start" });
    gate.handleEvent({ type: "message_start", message: startMsg });
    gate.handleEvent({ type: "message_end", message: errMsg });
    gate.handleEvent({ type: "turn_end", message: errMsg, toolResults: [] });
    gate.handleEvent({ type: "agent_end", messages: [errMsg] });

    expect(emitted.map((e) => e.type)).toEqual(["agent_start"]);
    const suppressed = gate.consumeSuppressed();
    expect(suppressed).not.toBeNull();
    expect(suppressed?.kind).toBe("pure");
    expect(suppressed?.events.map((e) => e.type)).toEqual([
      "message_start",
      "message_end",
      "turn_end",
      "agent_end",
    ]);
    expect(gate.consumeSuppressed()).toBeNull();

    gate.replay(suppressed!);
    expect(emitted.map((e) => e.type)).toEqual([
      "agent_start",
      "message_start",
      "message_end",
      "turn_end",
      "agent_end",
    ]);
  });

  it("captures degraded overflow with failedSeq when partial updates already flushed", () => {
    const { gate, emitted } = createGate({ lastLoggedAssistantSeq: () => 17 });
    const startMsg = assistantMsg({ content: [] });
    const errMsg = overflowError();

    gate.handleEvent({ type: "agent_start" });
    gate.handleEvent({ type: "message_start", message: startMsg });
    gate.handleEvent({
      type: "message_update",
      message: startMsg,
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hi", partial: startMsg },
    });
    gate.handleEvent({ type: "message_end", message: errMsg });
    gate.handleEvent({ type: "turn_end", message: errMsg, toolResults: [] });
    gate.handleEvent({ type: "agent_end", messages: [errMsg] });

    expect(emitted.map((e) => e.type)).toEqual(["agent_start", "message_start", "message_update", "message_end"]);
    const suppressed = gate.consumeSuppressed();
    expect(suppressed).not.toBeNull();
    expect(suppressed?.kind).toBe("degraded");
    expect(suppressed?.failedSeq).toBe(17);
    expect(suppressed?.events.map((e) => e.type)).toEqual(["turn_end", "agent_end"]);
  });

  it("marks silent overflow (Case 2) without suppressing events", () => {
    const { gate, emitted } = createGate({ contextWindow: 10_000 });
    const msg = assistantMsg({
      stopReason: "stop",
      usage: {
        input: 11_000,
        output: 50,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 11_050,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    });

    gate.handleEvent({ type: "message_start", message: msg });
    gate.handleEvent({ type: "message_end", message: msg });

    expect(gate.silentOverflow).toBe(true);
    expect(gate.consumeSuppressed()).toBeNull();
    expect(emitted.map((e) => e.type)).toEqual(["message_start", "message_end"]);
  });

  it("suppresses zero-output length overflow (Case 3)", () => {
    const { gate, emitted } = createGate({ contextWindow: 10_000 });
    const msg = assistantMsg({
      content: [],
      stopReason: "length",
      usage: {
        input: 10_000,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 10_000,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    });

    gate.handleEvent({ type: "message_start", message: msg });
    gate.handleEvent({ type: "message_end", message: msg });

    expect(emitted).toHaveLength(0);
    expect(gate.consumeSuppressed()?.kind).toBe("pure");
  });

  it("deduplicates agent_start across retry attempts and stops recovering at MAX_OVERFLOW_RECOVERIES", () => {
    const { gate, emitted } = createGate();
    const errMsg = overflowError();

    gate.handleEvent({ type: "agent_start" });
    for (let i = 0; i < MAX_OVERFLOW_RECOVERIES; i++) {
      gate.handleEvent({ type: "message_start", message: errMsg });
      gate.handleEvent({ type: "message_end", message: errMsg });
      expect(gate.consumeSuppressed()?.kind).toBe("pure");
      gate.advanceAttempt();
      gate.handleEvent({ type: "agent_start" });
    }

    expect(emitted.filter((e) => e.type === "agent_start")).toHaveLength(1);
    expect(gate.attemptIndex).toBe(MAX_OVERFLOW_RECOVERIES);

    gate.handleEvent({ type: "message_start", message: errMsg });
    gate.handleEvent({ type: "message_end", message: errMsg });
    expect(gate.consumeSuppressed()).toBeNull();
    expect(emitted.map((e) => e.type)).toEqual(["agent_start", "message_start", "message_end"]);
  });

  it("passes through non-overflow errors, non-assistant messages, and events when canRecover is false", () => {
    let recoverable = false;
    const { gate, emitted } = createGate({ canRecover: () => recoverable });
    const userMessage: Message = { role: "user", content: "hi", timestamp: 1 };
    const rateLimitErr = overflowError("429 Too Many Requests: rate limit exceeded");

    gate.handleEvent({ type: "message_start", message: userMessage });
    gate.handleEvent({ type: "message_end", message: userMessage });
    gate.handleEvent({ type: "message_start", message: overflowError() });
    gate.handleEvent({ type: "message_end", message: overflowError() });

    recoverable = true;
    gate.handleEvent({ type: "message_start", message: rateLimitErr });
    gate.handleEvent({ type: "message_end", message: rateLimitErr });

    expect(gate.consumeSuppressed()).toBeNull();
    expect(emitted).toHaveLength(6);
  });
});
