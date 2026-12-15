import { describe, expect, it, vi } from "vitest";
import { createApprovalGate } from "../../../services/session/approval-gate.js";
import { createAskGate } from "../../../services/session/ask-gate.js";
import { SessionControlBus } from "../../../services/session/control-bus.js";
import type { SessionControlEvent } from "../../../services/sessions/types.js";

describe("approval gate", () => {
  it("routes an approval request through the control bus and returns the decision", async () => {
    const bus = new SessionControlBus();
    const gate = createApprovalGate(bus);
    const events: SessionControlEvent[] = [];
    bus.setEventSink((e) => {
      events.push(e);
    });

    const pending = gate.request({
      requestId: "ap-1",
      toolCallId: "tc-1",
      toolName: "run_command",
      args: { command: "ls" },
    });
    expect(bus.pendingCount).toBe(1);
    expect(events).toEqual([
      {
        type: "control_request",
        requestId: "ap-1",
        kind: "approval",
        toolCallId: "tc-1",
        toolName: "run_command",
        args: { command: "ls" },
      },
    ]);
    bus.resolve("ap-1", { approved: true, reason: "looks safe" });

    await expect(pending).resolves.toEqual({ approved: true, reason: "looks safe" });
    expect(bus.pendingCount).toBe(0);
  });

  it("fails closed when nobody answers before the timeout", async () => {
    vi.useFakeTimers();
    const bus = new SessionControlBus();
    const gate = createApprovalGate(bus);
    try {
      const pending = gate.request({ requestId: "ap-2", toolCallId: "tc-2", toolName: "run_command", args: {} });
      vi.advanceTimersByTime(5 * 60 * 1000);
      await expect(pending).resolves.toEqual({ approved: false, reason: "approval timeout" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects when the session aborts while the approval is pending", async () => {
    const bus = new SessionControlBus();
    const gate = createApprovalGate(bus);
    const pending = gate.request({ requestId: "ap-3", toolCallId: "tc-3", toolName: "run_command", args: {} });
    bus.rejectAll("session aborted");

    await expect(pending).rejects.toThrow("session aborted");
  });
});

describe("ask gate", () => {
  it("returns the user's answer with timedOut false", async () => {
    const bus = new SessionControlBus();
    const gate = createAskGate(bus);
    const events: SessionControlEvent[] = [];
    bus.setEventSink((e) => {
      events.push(e);
    });

    const pending = gate.ask(
      { requestId: "q-1", toolCallId: "tc-1", toolName: "ask_user", args: { question: "next?" } },
      1000,
    );
    expect(events[0]).toMatchObject({ type: "control_request", requestId: "q-1", kind: "question" });
    bus.resolve("q-1", { answer: "do it", timedOut: false });

    await expect(pending).resolves.toEqual({ answer: "do it", timedOut: false });
  });

  it("times out with { timedOut: true } after the caller-supplied window", async () => {
    vi.useFakeTimers();
    const bus = new SessionControlBus();
    const gate = createAskGate(bus);
    try {
      const pending = gate.ask({ requestId: "q-2", toolCallId: "tc-2", toolName: "ask_user", args: {} }, 250);
      vi.advanceTimersByTime(250);
      await expect(pending).resolves.toEqual({ timedOut: true });
    } finally {
      vi.useRealTimers();
    }
  });
});
