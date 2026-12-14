import { describe, it, expect, vi } from "vitest";
import { SessionControlBus } from "../../../services/session/control-bus.js";
import type { SessionControlEvent } from "../../../services/sessions/types.js";

describe("SessionControlBus", () => {
  it("resolves a pending request via resolve()", async () => {
    const bus = new SessionControlBus();
    const p = bus.request(
      { requestId: "r1", kind: "approval", toolCallId: "tc1", toolName: "run_command", args: { command: "echo" } },
      60_000,
      { approved: false, reason: "approval timeout" },
    );
    expect(bus.pendingCount).toBe(1);
    bus.resolve("r1", { approved: true });
    const decision = await p;
    expect(decision).toEqual({ approved: true });
    expect(bus.pendingCount).toBe(0);
  });

  it("ignores resolve() for unknown requestId", () => {
    const bus = new SessionControlBus();
    expect(() => bus.resolve("nope", { approved: false })).not.toThrow();
  });

  it("resolves with timeoutDecision when the timer fires", async () => {
    const bus = new SessionControlBus();
    const p = bus.request(
      { requestId: "r2", kind: "approval", toolCallId: "tc2", toolName: "run_command", args: {} },
      40,
      { approved: false, reason: "approval timeout" },
    );
    const decision = await p;
    expect(decision).toEqual({ approved: false, reason: "approval timeout" });
    expect(bus.pendingCount).toBe(0);
  });

  it("rejects all pending requests on rejectAll()", async () => {
    const bus = new SessionControlBus();
    const p = bus.request(
      { requestId: "r3", kind: "approval", toolCallId: "tc3", toolName: "run_command", args: {} },
      60_000,
      { approved: false, reason: "approval timeout" },
    );
    bus.rejectAll("session aborted");
    await expect(p).rejects.toThrow("session aborted");
    expect(bus.pendingCount).toBe(0);
  });

  it("emits control_request on request and control_resolved on resolve", async () => {
    const bus = new SessionControlBus();
    const events: SessionControlEvent[] = [];
    bus.setEventSink((e) => {
      events.push(e);
    });
    const p = bus.request(
      { requestId: "r4", kind: "approval", toolCallId: "tc4", toolName: "run_command", args: { command: "ls" } },
      60_000,
      { approved: false, reason: "approval timeout" },
    );
    bus.resolve("r4", { approved: true });
    await p;
    bus.setEventSink(null);
    expect(events).toEqual([
      { type: "control_request", requestId: "r4", kind: "approval", toolCallId: "tc4", toolName: "run_command", args: { command: "ls" } },
      { type: "control_resolved", requestId: "r4", kind: "approval", approved: true, reason: undefined },
    ]);
  });

  it("swapEventSink returns the previous sink so a turn can restore it", async () => {
    const bus = new SessionControlBus();
    const outer: string[] = [];
    const inner: string[] = [];
    bus.setEventSink((e) => {
      outer.push(e.type);
    });
    const previous = bus.swapEventSink((e) => {
      inner.push(e.type);
    });
    const p = bus.request(
      { requestId: "r6", kind: "approval", toolCallId: "tc6", toolName: "run_command", args: {} },
      60_000,
      { approved: false },
    );
    bus.resolve("r6", { approved: true });
    await p;
    bus.swapEventSink(previous);
    const after = bus.request(
      { requestId: "r7", kind: "approval", toolCallId: "tc7", toolName: "run_command", args: {} },
      60_000,
      { approved: false },
    );
    bus.resolve("r7", { approved: false });
    await after;

    expect(inner).toEqual(["control_request", "control_resolved"]);
    expect(outer).toEqual(["control_request", "control_resolved"]);
  });

  it("isolates concurrent requests by requestId", async () => {
    const bus = new SessionControlBus();
    const p1 = bus.request({ requestId: "a", kind: "approval", toolCallId: "t1", toolName: "run_command", args: {} }, 60_000, { approved: false });
    const p2 = bus.request({ requestId: "b", kind: "approval", toolCallId: "t2", toolName: "run_command", args: {} }, 60_000, { approved: false });
    bus.resolve("b", { approved: true });
    const d2 = await p2;
    bus.resolve("a", { approved: false });
    const d1 = await p1;
    expect(d2).toEqual({ approved: true });
    expect(d1).toEqual({ approved: false });
  });

  it("does not emit after sink is cleared", async () => {
    const bus = new SessionControlBus();
    const sink = vi.fn();
    bus.setEventSink(sink);
    bus.setEventSink(null);
    const p = bus.request({ requestId: "r5", kind: "approval", toolCallId: "t", toolName: "run_command", args: {} }, 60_000, { approved: false });
    bus.resolve("r5", { approved: false });
    await p;
    expect(sink).not.toHaveBeenCalled();
  });

  it("emits control_request for question kind with correct shape", async () => {
    const bus = new SessionControlBus();
    const events: SessionControlEvent[] = [];
    bus.setEventSink((e) => {
      events.push(e);
    });
    const p = bus.request(
      { requestId: "q1", kind: "question", toolCallId: "tcq1", toolName: "ask_user", args: { question: "continue?" } },
      60_000,
      { timedOut: true },
    );
    bus.resolve("q1", { answer: "yes", timedOut: false });
    await p;
    bus.setEventSink(null);
    expect(events[0]).toEqual({
      type: "control_request",
      requestId: "q1",
      kind: "question",
      toolCallId: "tcq1",
      toolName: "ask_user",
      args: { question: "continue?" },
    });
  });

  it("resolves a question request and emits control_resolved with answer", async () => {
    const bus = new SessionControlBus();
    const events: SessionControlEvent[] = [];
    bus.setEventSink((e) => {
      events.push(e);
    });
    const p = bus.request(
      { requestId: "q2", kind: "question", toolCallId: "tcq2", toolName: "ask_user", args: { question: "pick one" } },
      60_000,
      { timedOut: true },
    );
    bus.resolve("q2", { answer: "xxx", timedOut: false });
    const decision = await p;
    bus.setEventSink(null);
    expect(decision).toEqual({ answer: "xxx", timedOut: false });
    expect(bus.pendingCount).toBe(0);
    expect(events[1]).toEqual({
      type: "control_resolved",
      requestId: "q2",
      kind: "question",
      answer: "xxx",
      timedOut: false,
    });
  });

  it("resolves a question request with timeout fallback when the timer fires", async () => {
    const bus = new SessionControlBus();
    const events: SessionControlEvent[] = [];
    bus.setEventSink((e) => {
      events.push(e);
    });
    const p = bus.request(
      { requestId: "q3", kind: "question", toolCallId: "tcq3", toolName: "ask_user", args: {} },
      40,
      { timedOut: true },
    );
    const decision = await p;
    bus.setEventSink(null);
    expect(decision).toEqual({ timedOut: true });
    expect(bus.pendingCount).toBe(0);
    expect(events[1]).toEqual({
      type: "control_resolved",
      requestId: "q3",
      kind: "question",
      timedOut: true,
    });
  });

  it("rejects a pending question request on rejectAll()", async () => {
    const bus = new SessionControlBus();
    const p = bus.request(
      { requestId: "q4", kind: "question", toolCallId: "tcq4", toolName: "ask_user", args: {} },
      60_000,
      { timedOut: true },
    );
    bus.rejectAll("session aborted");
    await expect(p).rejects.toThrow("session aborted");
    expect(bus.pendingCount).toBe(0);
  });

  it("rejectAll emits aborted control_resolved for every pending request", async () => {
    const bus = new SessionControlBus();
    const events: SessionControlEvent[] = [];
    bus.setEventSink((e) => {
      events.push(e);
    });
    const approval = bus.request(
      { requestId: "ra", kind: "approval", toolCallId: "tc", toolName: "run_command", args: {} },
      60_000,
      { approved: false },
    );
    const question = bus.request(
      { requestId: "rq", kind: "question", toolCallId: "tq", toolName: "ask_user", args: {} },
      60_000,
      { timedOut: true },
    );
    bus.rejectAll("session aborted");
    await expect(approval).rejects.toThrow("session aborted");
    await expect(question).rejects.toThrow("session aborted");
    expect(events).toEqual([
      { type: "control_request", requestId: "ra", kind: "approval", toolCallId: "tc", toolName: "run_command", args: {} },
      { type: "control_request", requestId: "rq", kind: "question", toolCallId: "tq", toolName: "ask_user", args: {} },
      { type: "control_resolved", requestId: "ra", kind: "approval", approved: false, aborted: true },
      { type: "control_resolved", requestId: "rq", kind: "question", timedOut: false, aborted: true },
    ]);
  });
});

describe("SessionControlBus timer and emit fault paths", () => {
  it("timeout resolution failure is contained: waiter still gets the fail-closed decision, no uncaught exception", async () => {
    vi.useFakeTimers();
    const bus = new SessionControlBus();
    bus.setEventSink((e) => {
      if (e.type === "control_resolved") throw new Error("EIO: resolved append fails in timer callback");
    });
    try {
      const decision = bus.request(
        { requestId: "t1", kind: "approval", toolCallId: "tc", toolName: "run_command", args: {} },
        5000,
        { approved: false, reason: "approval timeout" },
      );
      const capture = captureUncaught(() => {
        vi.advanceTimersByTime(5000);
      });
      capture.run();

      await expect(decision).resolves.toEqual({ approved: false, reason: "approval timeout" });
      expect(bus.pendingCount).toBe(0);
      expect(capture.caught).toHaveLength(0);
    } finally {
      bus.setEventSink(null);
      vi.useRealTimers();
    }
  });

  it("request emit failure rejects the gate without dangling pending entry or orphan timeout resolution", async () => {
    vi.useFakeTimers();
    const bus = new SessionControlBus();
    const resolvedEmits: SessionControlEvent[] = [];
    bus.setEventSink((e) => {
      if (e.type === "control_request") throw new Error("EIO: requested append fails");
      resolvedEmits.push(e);
    });
    try {
      const gate = bus.request(
        { requestId: "r1", kind: "approval", toolCallId: "tc", toolName: "run_command", args: {} },
        5000,
        { approved: false, reason: "approval timeout" },
      );

      await expect(gate).rejects.toThrow(/EIO/);
      expect(bus.pendingCount).toBe(0);

      vi.advanceTimersByTime(10000);
      expect(resolvedEmits).toHaveLength(0);
    } finally {
      bus.setEventSink(null);
      vi.useRealTimers();
    }
  });

  it("resolve() releases the decision only after the resolved event sink succeeds", async () => {
    const bus = new SessionControlBus();
    bus.setEventSink((e) => {
      if (e.type === "control_resolved") throw new Error("EIO: resolved append fails");
    });
    try {
      const gate = bus.request(
        { requestId: "q1", kind: "question", toolCallId: "tc", toolName: "ask_user", args: {} },
        60_000,
        { timedOut: true },
      );

      expect(() => bus.resolve("q1", { answer: "yes", timedOut: false })).not.toThrow();
      await expect(gate).rejects.toThrow(/EIO/);
      expect(bus.pendingCount).toBe(0);
      expect(() => bus.resolve("q1", { answer: "again", timedOut: false })).not.toThrow();
    } finally {
      bus.setEventSink(null);
    }
  });

  it("re-entrant resolve during the resolved emit is a no-op and emits exactly one record", async () => {
    const bus = new SessionControlBus();
    const resolvedEmits: SessionControlEvent[] = [];
    bus.setEventSink((e) => {
      if (e.type === "control_request") return;
      resolvedEmits.push(e);
      if (resolvedEmits.length === 1) {
        bus.resolve("r1", { approved: true });
      }
    });
    try {
      const gate = bus.request(
        { requestId: "r1", kind: "approval", toolCallId: "tc", toolName: "run_command", args: {} },
        60_000,
        { approved: false, reason: "approval timeout" },
      );

      bus.resolve("r1", { approved: true });
      await expect(gate).resolves.toEqual({ approved: true });
      expect(resolvedEmits).toHaveLength(1);
      expect(bus.pendingCount).toBe(0);
    } finally {
      bus.setEventSink(null);
    }
  });

  it("rejectAll isolates per-entry emit faults, converges every waiter and keeps going", async () => {
    const bus = new SessionControlBus();
    const aborted: string[] = [];
    bus.setEventSink((e) => {
      if (e.type !== "control_resolved" || e.aborted !== true) return;
      aborted.push(e.requestId);
      if (e.requestId === "ra") throw new Error("EIO: aborted resolution append fails");
    });
    const first = bus.request(
      { requestId: "ra", kind: "approval", toolCallId: "tc", toolName: "run_command", args: {} },
      60_000,
      { approved: false },
    );
    const second = bus.request(
      { requestId: "rb", kind: "approval", toolCallId: "tc", toolName: "run_command", args: {} },
      60_000,
      { approved: false },
    );
    try {
      expect(() => bus.rejectAll("session aborted")).not.toThrow();
      await expect(first).rejects.toThrow("session aborted");
      await expect(second).rejects.toThrow("session aborted");
      expect(aborted).toEqual(["ra", "rb"]);
      expect(bus.pendingCount).toBe(0);
    } finally {
      bus.setEventSink(null);
    }
  });

  it("does not start timeout timer until async control_request emit finishes", async () => {
    vi.useFakeTimers();
    const bus = new SessionControlBus();
    let resolveEmit!: () => void;
    const events: string[] = [];
    bus.setEventSink((e) => {
      events.push(e.type);
      if (e.type === "control_request") {
        return new Promise<void>((resolve) => {
          resolveEmit = resolve;
        });
      }
      return Promise.resolve();
    });
    try {
      const gate = bus.request(
        { requestId: "async-t1", kind: "approval", toolCallId: "tc", toolName: "run_command", args: {} },
        50,
        { approved: false, reason: "approval timeout" },
      );

      vi.advanceTimersByTime(500);
      expect(events).toEqual(["control_request"]);
      expect(bus.pendingCount).toBe(1);

      resolveEmit();
      await Promise.resolve();
      await Promise.resolve();

      vi.advanceTimersByTime(50);
      await expect(gate).resolves.toEqual({ approved: false, reason: "approval timeout" });
      expect(events).toEqual(["control_request", "control_resolved"]);
      expect(bus.pendingCount).toBe(0);
    } finally {
      bus.setEventSink(null);
      vi.useRealTimers();
    }
  });

  it("rejects gate without orphan resolved emit when async control_request fails", async () => {
    vi.useFakeTimers();
    const bus = new SessionControlBus();
    let rejectEmit!: (err: Error) => void;
    const resolved: SessionControlEvent[] = [];
    bus.setEventSink((e) => {
      if (e.type === "control_request") {
        return new Promise<void>((_resolve, reject) => {
          rejectEmit = reject;
        });
      }
      resolved.push(e);
      return Promise.resolve();
    });
    try {
      const gate = bus.request(
        { requestId: "async-fail", kind: "approval", toolCallId: "tc", toolName: "run_command", args: {} },
        50,
        { approved: false, reason: "approval timeout" },
      );
      rejectEmit(new Error("EIO: async persist failed"));

      await expect(gate).rejects.toThrow(/EIO: async persist failed/);
      expect(bus.pendingCount).toBe(0);
      vi.advanceTimersByTime(200);
      expect(resolved).toEqual([]);
    } finally {
      bus.setEventSink(null);
      vi.useRealTimers();
    }
  });

  it("rejectAll during in-flight async control_request avoids orphan resolved if request fails and emits abort only if request succeeds", async () => {
    const bus = new SessionControlBus();
    let rejectA!: (err: Error) => void;
    let resolveB!: () => void;
    const emitted: Array<{ type: string; requestId: string; aborted?: boolean }> = [];
    bus.setEventSink((e) => {
      emitted.push({
        type: e.type,
        requestId: e.requestId,
        ...(e.type === "control_resolved" && e.aborted !== undefined ? { aborted: e.aborted } : {}),
      });
      if (e.type === "control_request" && e.requestId === "ra") {
        return new Promise<void>((_resolve, reject) => {
          rejectA = reject;
        });
      }
      if (e.type === "control_request" && e.requestId === "rb") {
        return new Promise<void>((resolve) => {
          resolveB = resolve;
        });
      }
      return Promise.resolve();
    });

    const gateA = bus.request(
      { requestId: "ra", kind: "approval", toolCallId: "t1", toolName: "run_command", args: {} },
      60_000,
      { approved: false },
    );
    const gateB = bus.request(
      { requestId: "rb", kind: "approval", toolCallId: "t2", toolName: "run_command", args: {} },
      60_000,
      { approved: false },
    );

    bus.rejectAll("aborted while opening");
    await expect(gateA).rejects.toThrow("aborted while opening");
    await expect(gateB).rejects.toThrow("aborted while opening");
    expect(emitted).toEqual([
      { type: "control_request", requestId: "ra" },
      { type: "control_request", requestId: "rb" },
    ]);

    rejectA(new Error("EIO"));
    resolveB();
    await new Promise((r) => setTimeout(r, 0));

    expect(emitted).toEqual([
      { type: "control_request", requestId: "ra" },
      { type: "control_request", requestId: "rb" },
      { type: "control_resolved", requestId: "rb", aborted: true },
    ]);
    expect(bus.pendingCount).toBe(0);
  });

  it("serializes early resolve() behind in-flight async control_request and propagates async resolve persist failure", async () => {
    const bus = new SessionControlBus();
    let resolveReq!: () => void;
    const order: string[] = [];
    bus.setEventSink((e) => {
      order.push(`start:${e.type}`);
      if (e.type === "control_request") {
        return new Promise<void>((resolve) => {
          resolveReq = () => {
            order.push("done:control_request");
            resolve();
          };
        });
      }
      return Promise.resolve().then(() => {
        order.push("done:control_resolved");
      });
    });

    const gate = bus.request(
      { requestId: "early-r1", kind: "approval", toolCallId: "tc", toolName: "run_command", args: {} },
      60_000,
      { approved: false },
    );
    const resolveCall = bus.resolve("early-r1", { approved: true });
    await Promise.resolve();
    expect(order).toEqual(["start:control_request"]);

    resolveReq();
    await resolveCall;
    await expect(gate).resolves.toEqual({ approved: true });
    expect(order).toEqual([
      "start:control_request",
      "done:control_request",
      "start:control_resolved",
      "done:control_resolved",
    ]);

    bus.setEventSink((e) => {
      if (e.type === "control_resolved") {
        return Promise.reject(new Error("EIO: async resolve failed"));
      }
      return Promise.resolve();
    });
    const gate2 = bus.request(
      { requestId: "fail-r2", kind: "approval", toolCallId: "tc2", toolName: "run_command", args: {} },
      60_000,
      { approved: false },
    );
    await Promise.resolve();
    await bus.resolve("fail-r2", { approved: true });
    await expect(gate2).rejects.toThrow(/EIO: async resolve failed/);
    expect(bus.pendingCount).toBe(0);
  });
});

function captureUncaught(fn: () => void): { run: () => void; caught: unknown[] } {
  const caught: unknown[] = [];
  const run = () => {
    const existing = process.listeners("uncaughtException");
    process.removeAllListeners("uncaughtException");
    const mine = (err: unknown) => caught.push(err);
    process.on("uncaughtException", mine);
    try {
      fn();
    } finally {
      process.off("uncaughtException", mine);
      for (const listener of existing) process.on("uncaughtException", listener);
    }
  };
  return { run, caught };
}
