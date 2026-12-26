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
  const contextWindow =
    options && "contextWindow" in options ? (options.contextWindow ?? null) : 100_000;
  const gate = new OverflowEventGate({
    emit: (event) => emitted.push(event),
    contextWindow: () => contextWindow,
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

  it("replays only turn_end and agent_end on degraded overflow", () => {
    const { gate, emitted } = createGate({ lastLoggedAssistantSeq: () => 9 });
    const startMsg = assistantMsg({ content: [] });
    const errMsg = overflowError();

    gate.handleEvent({ type: "message_start", message: startMsg });
    gate.handleEvent({
      type: "message_update",
      message: startMsg,
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "partial", partial: startMsg },
    });
    gate.handleEvent({ type: "message_end", message: errMsg });
    gate.handleEvent({ type: "turn_end", message: errMsg, toolResults: [] });
    gate.handleEvent({ type: "agent_end", messages: [errMsg] });

    const suppressed = gate.consumeSuppressed();
    expect(suppressed?.kind).toBe("degraded");
    const countBeforeReplay = emitted.length;
    gate.replay(suppressed!);
    expect(emitted.slice(countBeforeReplay).map((e) => e.type)).toEqual(["turn_end", "agent_end"]);
  });

  it("flushes orphan bufferedStart on non-suppressed turn_end and agent_end", () => {
    const { gate: gateTurn, emitted: emittedTurn } = createGate();
    const startMsg = assistantMsg({ content: [] });
    gateTurn.handleEvent({ type: "message_start", message: startMsg });
    gateTurn.handleEvent({ type: "turn_end", message: startMsg, toolResults: [] });
    expect(emittedTurn.map((e) => e.type)).toEqual(["message_start", "turn_end"]);

    const { gate: gateAgent, emitted: emittedAgent } = createGate();
    gateAgent.handleEvent({ type: "message_start", message: startMsg });
    gateAgent.handleEvent({ type: "agent_end", messages: [] });
    expect(emittedAgent.map((e) => e.type)).toEqual(["message_start", "agent_end"]);
  });

  it("resets flushedStart across consecutive assistant messages even if a follow-up omits message_start", () => {
    const { gate, emitted } = createGate();
    const okMsg = assistantMsg({ content: [{ type: "text", text: "round 1" }] });
    const errMsg = overflowError();

    gate.handleEvent({ type: "message_start", message: okMsg });
    gate.handleEvent({
      type: "message_update",
      message: okMsg,
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "round 1", partial: okMsg },
    });
    gate.handleEvent({ type: "message_end", message: okMsg });
    gate.handleEvent({ type: "message_end", message: errMsg });

    const suppressed = gate.consumeSuppressed();
    expect(suppressed?.kind).toBe("pure");
    expect(suppressed?.events).toEqual([{ type: "message_end", message: errMsg }]);
    expect(emitted.map((e) => e.type)).toEqual(["message_start", "message_update", "message_end"]);
  });

  it("handles null contextWindow: Case 1 recovers while Case 2 and Case 3 do not trigger", () => {
    const { gate, emitted } = createGate({ contextWindow: null });
    const highInputStop = assistantMsg({
      stopReason: "stop",
      usage: {
        input: 999_999,
        output: 10,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 1_000_009,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    });
    const highInputLength = assistantMsg({
      content: [],
      stopReason: "length",
      usage: {
        input: 999_999,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 999_999,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    });

    gate.handleEvent({ type: "message_start", message: highInputStop });
    gate.handleEvent({ type: "message_end", message: highInputStop });
    gate.handleEvent({ type: "message_start", message: highInputLength });
    gate.handleEvent({ type: "message_end", message: highInputLength });
    expect(gate.silentOverflow).toBe(false);
    expect(gate.consumeSuppressed()).toBeNull();
    expect(emitted).toHaveLength(4);

    const errMsg = overflowError();
    gate.handleEvent({ type: "message_start", message: errMsg });
    gate.handleEvent({ type: "message_end", message: errMsg });
    expect(gate.consumeSuppressed()?.kind).toBe("pure");
  });
});
