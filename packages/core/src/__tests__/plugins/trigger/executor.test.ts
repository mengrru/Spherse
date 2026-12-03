import { describe, it, expect, vi } from "vitest";
import { TriggerExecutor, type TriggerSessions } from "../../../plugins/trigger/executor.js";
import type { TriggerStore } from "../../../store/trigger.js";
import type { TriggerEntry } from "../../../types.js";

function makeEntry(overrides?: Partial<TriggerEntry>): TriggerEntry {
  return {
    id: "tr-1",
    enabled: true,
    type: "event",
    eventName: "evt",
    mode: "new_session",
    message: "Hello {{payload}}",
    notify: false,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

interface DepsOptions {
  sendMessage?: TriggerSessions["sendMessage"];
  sessionStatus?: "active" | "archived";
}

function makeDeps(overrides?: DepsOptions) {
  const sessions = {
    createSession: vi.fn(async () => "s-new"),
    restoreSession: vi.fn(async (_a: string, _s: string) => "s-restored"),
    sendMessage:
      overrides?.sendMessage ??
      (vi.fn(async (_sid: string, _msg: string, _attachments: unknown[], onEvent: (e: { type: string }) => void) => {
        onEvent({ type: "agent_end" });
      }) as unknown as TriggerSessions["sendMessage"]),
    getSession: vi.fn((_agentId: string, _sessionId: string) =>
      overrides?.sessionStatus ? { status: overrides.sessionStatus } : null,
    ),
  };
  const store = { update: vi.fn(), appendLog: vi.fn() } as unknown as TriggerStore;
  const getTriggerStore = vi.fn(() => store);
  const executor = new TriggerExecutor({ sessions: sessions as unknown as TriggerSessions, getTriggerStore });
  return { executor, sessions, store, getTriggerStore };
}

describe("TriggerExecutor", () => {
  it("creates a session, sends the templated message, logs success and emits lifecycle events", async () => {
    const { executor, sessions, store } = makeDeps();
    const triggered = vi.fn();
    const completed = vi.fn();
    executor.on("trigger_triggered", triggered);
    executor.on("trigger_completed", completed);

    await executor.fire(makeEntry(), "a1", "Agent", "world");

    expect(sessions.createSession).toHaveBeenCalledWith("a1", "triggered");
    expect(sessions.sendMessage).toHaveBeenCalledWith(
      "s-new",
      "Hello world",
      [],
      expect.any(Function),
      { source: "triggered", triggerName: "evt" },
    );
    expect(triggered).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: "a1", triggerId: "tr-1" }),
    );
    expect(store.appendLog).toHaveBeenCalledWith(
      expect.objectContaining({ status: "success", sessionId: "s-new" }),
    );
    expect(completed).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: "a1", triggerId: "tr-1", sessionId: "s-new", status: "success" }),
    );
  });

  it("records a failed log and emits trigger_failed when send fails", async () => {
    const { executor, store } = makeDeps({
      sendMessage: vi.fn(async () => {
        throw new Error("boom");
      }) as unknown as TriggerSessions["sendMessage"],
    });
    const failed = vi.fn();
    executor.on("trigger_failed", failed);

    await executor.fire(makeEntry(), "a1", "Agent", "");

    expect(store.appendLog).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", error: "Error: boom" }),
    );
    expect(failed).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: "a1", triggerId: "tr-1", error: "Error: boom" }),
    );
  });

  it("records a failed log and emits trigger_failed when the turn ends with stopReason error", async () => {
    const { executor, store } = makeDeps({
      sendMessage: vi.fn(async (
        _sid: string,
        _msg: string,
        _attachments: unknown[],
        onEvent: (e: { type: string; messages?: Array<{ role: string; stopReason?: string; errorMessage?: string }> }) => void,
      ) => {
        onEvent({
          type: "agent_end",
          messages: [{ role: "assistant", stopReason: "error", errorMessage: "stream dropped" }],
        });
      }) as unknown as TriggerSessions["sendMessage"],
    });
    const failed = vi.fn();
    const completed = vi.fn();
    executor.on("trigger_failed", failed);
    executor.on("trigger_completed", completed);

    await executor.fire(makeEntry(), "a1", "Agent", "");

    expect(store.appendLog).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        sessionId: "s-new",
        error: expect.stringContaining("stream dropped"),
      }),
    );
    expect(failed).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: "a1", triggerId: "tr-1" }),
    );
    expect(completed).not.toHaveBeenCalled();
  });

  it("records a failed log when the turn ends with stopReason aborted", async () => {
    const { executor, store } = makeDeps({
      sendMessage: vi.fn(async (
        _sid: string,
        _msg: string,
        _attachments: unknown[],
        onEvent: (e: { type: string; messages?: Array<{ role: string; stopReason?: string }> }) => void,
      ) => {
        onEvent({
          type: "agent_end",
          messages: [{ role: "assistant", stopReason: "aborted" }],
        });
      }) as unknown as TriggerSessions["sendMessage"],
    });

    await executor.fire(makeEntry(), "a1", "Agent", "");

    expect(store.appendLog).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", error: expect.stringContaining("aborted") }),
    );
  });

  it("recovers when the trigger_triggered listener throws", async () => {
    const { executor, store } = makeDeps();
    executor.on("trigger_triggered", () => {
      throw new Error("listener boom");
    });
    const failed = vi.fn();
    executor.on("trigger_failed", failed);

    await executor.fire(makeEntry(), "a1", "Agent", "");

    expect(executor.isRunning("tr-1")).toBe(false);
    expect(store.appendLog).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", error: "Error: listener boom" }),
    );
    expect(failed).toHaveBeenCalled();
  });

  it("restores the configured target in existing_session mode without creating", async () => {
    const { executor, sessions } = makeDeps({ sessionStatus: "active" });
    await executor.fire(
      makeEntry({ mode: "existing_session", targetSessionId: "s-target" }),
      "a1",
      "Agent",
      "",
    );
    expect(sessions.getSession).toHaveBeenCalledWith("a1", "s-target");
    expect(sessions.restoreSession).toHaveBeenCalledWith("a1", "s-target");
    expect(sessions.createSession).not.toHaveBeenCalled();
  });

  it("fails without restoring when the existing_session target is not active", async () => {
    const { executor, sessions, store } = makeDeps({ sessionStatus: "archived" });
    const failed = vi.fn();
    executor.on("trigger_failed", failed);

    await executor.fire(
      makeEntry({ mode: "existing_session", targetSessionId: "s-gone" }),
      "a1",
      "Agent",
      "",
    );

    expect(sessions.restoreSession).not.toHaveBeenCalled();
    expect(sessions.createSession).not.toHaveBeenCalled();
    expect(sessions.sendMessage).not.toHaveBeenCalled();
    expect(store.appendLog).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        error: expect.stringContaining("not an active session"),
      }),
    );
    expect(failed).toHaveBeenCalled();
  });

  it("fails when existing_session has no targetSessionId", async () => {
    const { executor, store } = makeDeps({ sessionStatus: "active" });
    const failed = vi.fn();
    executor.on("trigger_failed", failed);

    await executor.fire(makeEntry({ mode: "existing_session" }), "a1", "Agent", "");

    expect(failed).toHaveBeenCalled();
    expect(store.appendLog).toHaveBeenCalledWith(expect.objectContaining({ status: "failed" }));
  });

  it("reuses the bound session when it still exists", async () => {
    const { executor, sessions, store } = makeDeps({ sessionStatus: "active" });
    await executor.fire(makeEntry({ mode: "reusable_session", boundSessionId: "s-bound" }), "a1", "Agent", "");
    expect(sessions.restoreSession).toHaveBeenCalledWith("a1", "s-bound");
    expect(sessions.createSession).not.toHaveBeenCalled();
    expect(store.update).not.toHaveBeenCalled();
  });

  it("creates and binds a fresh session when the bound one is gone", async () => {
    const { executor, sessions, store } = makeDeps();
    await executor.fire(makeEntry({ mode: "reusable_session", boundSessionId: "s-gone" }), "a1", "Agent", "");
    expect(sessions.createSession).toHaveBeenCalledWith("a1", "triggered");
    expect(store.update).toHaveBeenCalledWith("tr-1", { boundSessionId: "s-new" });
  });

  it("fails on unknown mode", async () => {
    const { executor, store } = makeDeps();
    const failed = vi.fn();
    executor.on("trigger_failed", failed);

    await executor.fire(makeEntry({ mode: "nope" as TriggerEntry["mode"] }), "a1", "Agent", "");

    expect(failed).toHaveBeenCalled();
    expect(store.appendLog).toHaveBeenCalledWith(expect.objectContaining({ status: "failed" }));
  });

  it("guards concurrent fires of the same trigger id", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { executor, sessions } = makeDeps({
      sendMessage: vi.fn(async () => {
        await gate;
      }) as unknown as TriggerSessions["sendMessage"],
    });

    const first = executor.fire(makeEntry(), "a1", "Agent", "");
    expect(executor.isRunning("tr-1")).toBe(true);
    await executor.fire(makeEntry(), "a1", "Agent", "");
    release();
    await first;

    expect(sessions.sendMessage).toHaveBeenCalledTimes(1);
    expect(executor.isRunning("tr-1")).toBe(false);
  });

  it("falls back to eventName when the trigger has no name", async () => {
    const { executor, store } = makeDeps();
    await executor.fire(makeEntry({ name: undefined }), "a1", "Agent", "");
    expect(store.appendLog).toHaveBeenCalledWith(
      expect.objectContaining({ triggerName: "evt" }),
    );
  });

  it("forgets in-flight ids on forgetAll", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { executor } = makeDeps({
      sendMessage: vi.fn(async () => {
        await gate;
      }) as unknown as TriggerSessions["sendMessage"],
    });
    const first = executor.fire(makeEntry(), "a1", "Agent", "");
    expect(executor.isRunning("tr-1")).toBe(true);
    executor.forgetAll();
    expect(executor.isRunning("tr-1")).toBe(false);
    release();
    await first;
  });
});
