import { describe, expect, it, vi } from "vitest";
import type { SessionEvent } from "@spherse/core";
import {
  collectOpenTurnPendingControls,
  detectOpenTurn,
  replayHandshake,
} from "../../chat/chat-replay.js";

function createSource(events: SessionEvent[] | null) {
  const getActiveSessionEvents = vi.fn(() => events);
  return { getActiveSessionEvents };
}

function event(type: string, seq: number, data: Record<string, unknown> = {}): SessionEvent {
  return { type, seq, time: 1, data } as unknown as SessionEvent;
}

function controlRequested(seq: number, requestId: string): SessionEvent {
  return event("control/requested", seq, {
    requestId,
    kind: "approval",
    toolCallId: `tc-${requestId}`,
    toolName: "run_command",
    args: { command: "ls" },
  });
}

function controlResolved(seq: number, requestId: string): SessionEvent {
  return event("control/resolved", seq, {
    requestId,
    kind: "approval",
    approved: true,
  });
}

describe("detectOpenTurn", () => {
  it("returns null when the session is not active", () => {
    const source = createSource(null);
    expect(detectOpenTurn(source, "s1")).toBeNull();
  });

  it("returns false for an empty log", () => {
    const source = createSource([]);
    expect(detectOpenTurn(source, "s1")).toBe(false);
  });

  it("returns true for a trailing turn/start and false for a trailing turn/end", () => {
    expect(detectOpenTurn(createSource([event("turn/start", 0)]), "s1")).toBe(true);
    expect(
      detectOpenTurn(createSource([event("turn/start", 0), event("turn/end", 1)]), "s1"),
    ).toBe(false);
  });

  it("scans backwards across long event lists", () => {
    const events: SessionEvent[] = [event("turn/start", 0)];
    for (let seq = 1; seq < 250; seq++) events.push(event("user/message", seq));

    expect(detectOpenTurn(createSource(events), "s1")).toBe(true);
  });
});

describe("collectOpenTurnPendingControls", () => {
  it("returns empty when log is empty, has no turn/start, or latest turn ended", () => {
    expect(collectOpenTurnPendingControls([])).toEqual([]);
    expect(collectOpenTurnPendingControls([controlRequested(0, "r1")])).toEqual([]);
    expect(
      collectOpenTurnPendingControls([
        event("turn/start", 0),
        controlRequested(1, "r1"),
        event("turn/end", 2, { reason: "completed" }),
      ]),
    ).toEqual([]);
  });

  it("returns only unresolved control/requested events from the current open turn", () => {
    const stale = controlRequested(1, "stale");
    const resolved = controlRequested(4, "r1");
    const pendingA = controlRequested(5, "r2");
    const pendingB = controlRequested(7, "r3");
    const events = [
      event("turn/start", 0),
      stale,
      event("turn/end", 2, { reason: "aborted" }),
      event("turn/start", 3),
      resolved,
      pendingA,
      controlResolved(6, "r1"),
      pendingB,
    ];

    expect(collectOpenTurnPendingControls(events)).toEqual([pendingA, pendingB]);
  });
});

describe("replayHandshake", () => {
  it("returns false and sends nothing when the session is not active", () => {
    const sent: unknown[] = [];

    const ok = replayHandshake({
      source: createSource(null),
      sessionId: "s1",
      since: 0,
      snapshot: [{ type: "assistant_stream", streamId: "s1", text: "hi" }],
      runActive: true,
      notify: (ev) => sent.push(ev),
    });

    expect(ok).toBe(false);
    expect(sent).toEqual([]);
  });

  it("sends session_ready with running flag, open-turn pending controls, and snapshot on cold attach", () => {
    const pendingControl = controlRequested(2, "r-pending");
    const source = createSource([
      event("turn/start", 0),
      controlRequested(1, "r-done"),
      pendingControl,
      controlResolved(3, "r-done"),
    ]);
    const snapshot = [{ type: "assistant_stream", streamId: "s1", text: "working" }];
    const sent: unknown[] = [];

    const ok = replayHandshake({
      source,
      sessionId: "s1",
      since: undefined,
      snapshot,
      runActive: true,
      notify: (ev) => sent.push(ev),
    });

    expect(ok).toBe(true);
    expect(sent).toEqual([
      { type: "session_ready", lastSeq: 3, replay: true, running: true },
      { type: "session_event", event: pendingControl },
      { type: "assistant_stream", streamId: "s1", text: "working" },
    ]);
  });

  it("skips pending controls on cold attach when runActive is false", () => {
    const source = createSource([event("turn/start", 0), controlRequested(1, "r1")]);
    const sent: unknown[] = [];

    const ok = replayHandshake({
      source,
      sessionId: "s1",
      since: undefined,
      snapshot: [],
      runActive: false,
      notify: (ev) => sent.push(ev),
    });

    expect(ok).toBe(true);
    expect(sent).toEqual([
      { type: "session_ready", lastSeq: 1, replay: true, running: false },
    ]);
  });

  it("replays persisted events after the since cursor before the snapshot", () => {
    const source = createSource([event("turn/start", 8), controlRequested(9, "r1")]);
    const sent: unknown[] = [];

    const ok = replayHandshake({
      source,
      sessionId: "s1",
      since: 7,
      snapshot: [{ type: "assistant_stream", streamId: "s1", text: "partial" }],
      runActive: true,
      notify: (ev) => sent.push(ev),
    });

    expect(ok).toBe(true);
    expect(source.getActiveSessionEvents).toHaveBeenCalledWith("s1");
    expect(sent).toEqual([
      { type: "session_ready", lastSeq: 9, replay: true, running: true },
      { type: "replay_events", events: [event("turn/start", 8), controlRequested(9, "r1")] },
      { type: "replay_done" },
      { type: "assistant_stream", streamId: "s1", text: "partial" },
    ]);
  });

  it("batches replay events in chunks of 200", () => {
    const events: SessionEvent[] = [];
    for (let seq = 0; seq < 250; seq++) events.push(event("user/message", seq));
    const sent: Array<{ type: string; events?: unknown[] }> = [];

    const ok = replayHandshake({
      source: createSource(events),
      sessionId: "s1",
      since: -1,
      snapshot: [],
      runActive: false,
      notify: (ev) => sent.push(ev as { type: string; events?: unknown[] }),
    });

    expect(ok).toBe(true);
    expect(sent[0]).toEqual({ type: "session_ready", lastSeq: 249, replay: true, running: false });
    const batches = sent.filter((item) => item.type === "replay_events");
    expect(batches.map((batch) => batch.events?.length)).toEqual([200, 50]);
    expect(sent.at(-1)).toEqual({ type: "replay_done" });
  });
});
