import { describe, expect, it, vi } from "vitest";
import type { SessionEvent } from "@spherse/core";
import { detectOpenTurn, replayHandshake } from "../../chat/chat-replay.js";

function createSource(events: SessionEvent[] | null) {
  const getActiveSessionEvents = vi.fn(() => events);
  return { getActiveSessionEvents };
}

function event(type: string, seq: number): SessionEvent {
  return { type, seq, time: 1, data: {} } as unknown as SessionEvent;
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

describe("replayHandshake", () => {
  it("returns false and sends nothing when the session is not active", () => {
    const sent: unknown[] = [];

    const ok = replayHandshake({
      source: createSource(null),
      sessionId: "s1",
      since: 0,
      snapshot: [{ type: "agent_start" }],
      runActive: true,
      notify: (ev) => sent.push(ev),
    });

    expect(ok).toBe(false);
    expect(sent).toEqual([]);
  });

  it("sends session_ready, snapshot and run_status without a since cursor", () => {
    const source = createSource([event("turn/start", 0)]);
    const snapshot = [{ type: "agent_start" }];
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
      { type: "session_ready", lastSeq: 0, replay: true },
      { type: "agent_start" },
      { type: "run_status", active: true },
    ]);
  });

  it("replays persisted events after the since cursor before the snapshot", () => {
    const source = createSource([event("turn/start", 8), event("turn/start", 9)]);
    const sent: unknown[] = [];

    const ok = replayHandshake({
      source,
      sessionId: "s1",
      since: 7,
      snapshot: [{ type: "message_update" }],
      runActive: true,
      notify: (ev) => sent.push(ev),
    });

    expect(ok).toBe(true);
    expect(source.getActiveSessionEvents).toHaveBeenCalledWith("s1");
    expect(sent).toEqual([
      { type: "session_ready", lastSeq: 9, replay: true },
      { type: "replay_events", events: [event("turn/start", 8), event("turn/start", 9)] },
      { type: "replay_done" },
      { type: "message_update" },
      { type: "run_status", active: true },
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
    const batches = sent.filter((item) => item.type === "replay_events");
    expect(batches.map((batch) => batch.events?.length)).toEqual([200, 50]);
    expect(sent.at(-1)).toEqual({ type: "run_status", active: false });
  });
});
