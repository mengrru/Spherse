import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionMessagesPageResponse } from "@spherse/contracts";
import { createSessionRecovery, type RecoveryHost, type SessionReadyInfo } from "./session-recovery";
import type { AgentEvent } from "../model/agent-event-parse";
import type { DecodedFrame } from "./decode";

function page(): SessionMessagesPageResponse {
  return { entries: [], hasMore: false, oldestId: null };
}

function event(streamId: string): DecodedFrame {
  return { kind: "event", event: { type: "assistant_stream", streamId, text: streamId } };
}

function sessionReady(replay = true, running = false, lastSeq = 0): DecodedFrame {
  return { kind: "session-ready", lastSeq, replay, running };
}

function createHost(overrides: Partial<RecoveryHost> = {}) {
  const calls = {
    applied: 0,
    sessionReady: [] as SessionReadyInfo[],
    finished: [] as Array<SessionReadyInfo | undefined>,
    persisted: [] as string[][],
    emitted: [] as AgentEvent[][],
    history: [] as Array<[string, boolean]>,
    order: [] as string[],
  };
  const host: RecoveryHost = {
    fetchPage: vi.fn().mockResolvedValue(page()),
    applyPage: () => {
      calls.applied += 1;
      calls.order.push("applyPage");
    },
    applySessionReady: (ready) => {
      calls.sessionReady.push(ready);
      calls.order.push("applySessionReady");
    },
    applyPersistedEvents: (events) => {
      calls.persisted.push(events.map((item) => item.type));
      calls.order.push("persisted");
    },
    finishReplay: (ready) => {
      calls.finished.push(ready);
      calls.order.push("finishReplay");
    },
    emitEvents: (events) => {
      calls.emitted.push(events);
      calls.order.push("emit");
    },
    setHistory: (status, error) => {
      calls.history.push([status, error]);
    },
    getHistoryStatus: () => "pending",
    isAlive: () => true,
    ...overrides,
  };
  return { host, calls };
}

describe("session recovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reconciles over HTTP on a cold open and buffers frames until the page lands", async () => {
    const { host, calls } = createHost();
    const recovery = createSessionRecovery(host);

    recovery.onOpen(undefined);
    expect(calls.history[0]).toEqual(["syncing", false]);
    expect(recovery.onFrame(event("buffered"))).toBe(true);

    await vi.advanceTimersByTimeAsync(0);
    expect(calls.applied).toBe(1);
    expect(calls.emitted).toEqual([[{ type: "assistant_stream", streamId: "buffered", text: "buffered" }]]);
    expect(calls.history.at(-1)).toEqual(["ready", false]);
    expect(recovery.onFrame(event("live"))).toBe(false);
  });

  it("applies cold-attach session_ready received during http-sync after applyPage and before buffered events", async () => {
    const { host, calls } = createHost();
    const recovery = createSessionRecovery(host);

    recovery.onOpen(undefined);
    expect(recovery.onFrame(sessionReady(false, true, 9))).toBe(true);
    expect(recovery.onFrame(event("buffered"))).toBe(true);
    expect(calls.sessionReady).toEqual([]);

    await vi.advanceTimersByTimeAsync(0);
    expect(calls.sessionReady).toEqual([{ lastSeq: 9, running: true }]);
    expect(calls.order).toEqual(["applyPage", "applySessionReady", "emit"]);
    expect(calls.history.at(-1)).toEqual(["ready", false]);
  });

  it("applies cold-attach session_ready immediately when it arrives in live mode", async () => {
    const { host, calls } = createHost();
    const recovery = createSessionRecovery(host);

    recovery.onOpen(undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.sessionReady).toEqual([]);

    expect(recovery.onFrame(sessionReady(false, true, 12))).toBe(true);
    expect(calls.sessionReady).toEqual([{ lastSeq: 12, running: true }]);
    expect(recovery.onFrame(event("live"))).toBe(false);
  });

  it("replays from since on a warm open before delivering buffered live frames", () => {
    const { host, calls } = createHost();
    const recovery = createSessionRecovery(host);

    recovery.onOpen(5);
    expect(host.fetchPage).not.toHaveBeenCalled();
    expect(recovery.onFrame(sessionReady(true, true, 7))).toBe(true);
    expect(recovery.onFrame(event("m1"))).toBe(true);
    expect(recovery.onFrame({
      kind: "replay-events",
      events: [{ type: "user/message" }],
    } as unknown as DecodedFrame)).toBe(true);
    expect(recovery.onFrame({
      kind: "replay-events",
      events: [{ type: "assistant/message" }],
    } as unknown as DecodedFrame)).toBe(true);
    expect(calls.emitted).toEqual([]);

    expect(recovery.onFrame({ kind: "replay-done" })).toBe(true);

    expect(calls.persisted).toEqual([["user/message"], ["assistant/message"]]);
    expect(calls.finished).toEqual([{ lastSeq: 7, running: true }]);
    expect(calls.emitted).toEqual([[{ type: "assistant_stream", streamId: "m1", text: "m1" }]]);
    expect(calls.history.at(-1)).toEqual(["ready", false]);
    expect(calls.order).toEqual(["persisted", "persisted", "finishReplay", "emit"]);
    expect(recovery.onFrame(event("live"))).toBe(false);
  });

  it("passes session_ready info to finishReplay on 0-event replay_done for both running=false and running=true", () => {
    const idle = createHost();
    const idleRecovery = createSessionRecovery(idle.host);
    idleRecovery.onOpen(5);
    expect(idleRecovery.onFrame(sessionReady(true, false, 5))).toBe(true);
    expect(idleRecovery.onFrame({ kind: "replay-done" })).toBe(true);
    expect(idle.calls.persisted).toEqual([]);
    expect(idle.calls.finished).toEqual([{ lastSeq: 5, running: false }]);
    expect(idle.calls.history.at(-1)).toEqual(["ready", false]);

    const active = createHost();
    const activeRecovery = createSessionRecovery(active.host);
    activeRecovery.onOpen(5);
    expect(activeRecovery.onFrame(sessionReady(true, true, 5))).toBe(true);
    expect(activeRecovery.onFrame({ kind: "replay-done" })).toBe(true);
    expect(active.calls.persisted).toEqual([]);
    expect(active.calls.finished).toEqual([{ lastSeq: 5, running: true }]);
    expect(active.calls.history.at(-1)).toEqual(["ready", false]);
  });

  it("falls back to HTTP reconciliation when the first frame is not session_ready", async () => {
    const { host, calls } = createHost();
    const recovery = createSessionRecovery(host);

    recovery.onOpen(5);
    expect(host.fetchPage).not.toHaveBeenCalled();
    expect(recovery.onFrame(event("legacy"))).toBe(true);

    await vi.advanceTimersByTimeAsync(0);
    expect(calls.applied).toBe(1);
    expect(calls.emitted).toEqual([[{ type: "assistant_stream", streamId: "legacy", text: "legacy" }]]);
    expect(calls.history.at(-1)).toEqual(["ready", false]);
  });

  it("falls back to HTTP reconciliation when the server cannot replay and applies pending session_ready", async () => {
    const { host, calls } = createHost();
    const recovery = createSessionRecovery(host);

    recovery.onOpen(5);
    expect(recovery.onFrame(sessionReady(false, false, 10))).toBe(true);

    await vi.advanceTimersByTimeAsync(0);
    expect(calls.applied).toBe(1);
    expect(calls.sessionReady).toEqual([{ lastSeq: 10, running: false }]);
    expect(calls.order).toEqual(["applyPage", "applySessionReady"]);
    expect(calls.history.at(-1)).toEqual(["ready", false]);
  });

  it("retries with backoff before failing and keeps the never-ready error semantics", async () => {
    const fetchPage = vi.fn()
      .mockRejectedValueOnce(new Error("nope"))
      .mockRejectedValueOnce(new Error("nope"))
      .mockRejectedValueOnce(new Error("nope"))
      .mockRejectedValueOnce(new Error("nope"));

    const pending = createHost({ fetchPage });
    const pendingRecovery = createSessionRecovery(pending.host);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    pendingRecovery.onOpen(undefined);
    pendingRecovery.onFrame(sessionReady(false, true, 3));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(0);
    expect(pending.calls.sessionReady).toEqual([{ lastSeq: 3, running: true }]);
    expect(pending.calls.history.at(-1)).toEqual(["pending", true]);
    warn.mockRestore();

    const ready = createHost({
      fetchPage: vi.fn().mockRejectedValue(new Error("nope")),
      getHistoryStatus: () => "ready",
    });
    const readyRecovery = createSessionRecovery(ready.host);
    const warn2 = vi.spyOn(console, "warn").mockImplementation(() => {});
    readyRecovery.onOpen(undefined);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(0);
    expect(ready.calls.history.at(-1)).toEqual(["ready", false]);
    warn2.mockRestore();
  });

  it("succeeds after a transient failure", async () => {
    const fetchPage = vi.fn()
      .mockRejectedValueOnce(new Error("nope"))
      .mockResolvedValue(page());
    const { host, calls } = createHost({ fetchPage });
    const recovery = createSessionRecovery(host);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    recovery.onOpen(undefined);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.applied).toBe(1);
    expect(calls.history.at(-1)).toEqual(["ready", false]);
    warn.mockRestore();
  });

  it("cancel stops the retry chain", async () => {
    const fetchPage = vi.fn().mockRejectedValue(new Error("nope"));
    const { host } = createHost({ fetchPage });
    const recovery = createSessionRecovery(host);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    recovery.onOpen(undefined);
    await vi.advanceTimersByTimeAsync(0);
    recovery.cancel();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("flushes buffered frames and restores history status when the socket closes mid-sync", () => {
    const { host, calls } = createHost({
      fetchPage: vi.fn().mockImplementation(() => new Promise(() => {})),
    });
    const recovery = createSessionRecovery(host);

    recovery.onOpen(undefined);
    recovery.onFrame(event("buffered"));
    recovery.onClose();

    expect(calls.emitted).toEqual([[{ type: "assistant_stream", streamId: "buffered", text: "buffered" }]]);
    expect(calls.history.at(-1)).toEqual(["pending", false]);
  });

  it("flushes buffered frames during replay when the socket closes", () => {
    const { host, calls } = createHost();
    const recovery = createSessionRecovery(host);

    recovery.onOpen(5);
    recovery.onFrame(sessionReady(true, true, 5));
    recovery.onFrame(event("snapshot"));
    recovery.onClose();

    expect(calls.emitted).toEqual([[{ type: "assistant_stream", streamId: "snapshot", text: "snapshot" }]]);
    expect(calls.history.at(-1)).toEqual(["pending", false]);
  });
});
