import { describe, expect, it } from "vitest";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { SessionEvent } from "../../services/sessions/events.js";
import { hasNonMonotonicSeq, reconcileSessionEventSequence } from "../../store/session-event-repair.js";

function userMsg(text: string, timestamp = 1): AgentMessage {
  return { role: "user", content: text, timestamp } as AgentMessage;
}

function assistantMsg(text: string, timestamp = 2): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-responses",
    provider: "openai",
    model: "gpt-4o",
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp,
  };
}

function toolResultMsg(toolCallId: string, text: string, isError = false): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId,
    toolName: "read_file",
    content: [{ type: "text", text }],
    isError,
    timestamp: 3,
  };
}

describe("reconcileSessionEventSequence", () => {
  it("takes fast path without repair for healthy contiguous sequences", () => {
    const events: SessionEvent[] = [
      { seq: 0, type: "user/message", time: 1, data: { message: userMsg("hi") } },
      { seq: 1, type: "turn/start", time: 2, data: {} },
      { seq: 2, type: "assistant/message", time: 3, data: { message: assistantMsg("hello") } },
      { seq: 3, type: "turn/end", time: 4, data: { reason: "completed" } },
    ];
    const result = reconcileSessionEventSequence(events, "s1");
    expect(result.repaired).toBe(false);
    expect(result.events).toEqual(events);
    expect(result.stats).toEqual({
      originalCount: 4,
      repairedCount: 4,
      droppedDuplicates: 0,
      droppedRedundantTurnEnds: 0,
      resequenced: 0,
    });
  });

  it("still throws Corrupt event log on forward seq gaps", () => {
    const startGap: SessionEvent[] = [{ seq: 5, type: "turn/start", time: 1, data: {} }];
    expect(() => reconcileSessionEventSequence(startGap, "s-gap")).toThrow(
      /Corrupt event log for session s-gap: expected seq 0 got 5/,
    );

    const midGap: SessionEvent[] = [
      { seq: 0, type: "turn/start", time: 1, data: {} },
      { seq: 1, type: "turn/end", time: 2, data: { reason: "completed" } },
      { seq: 3, type: "turn/start", time: 3, data: {} },
    ];
    expect(() => reconcileSessionEventSequence(midGap, "s-gap")).toThrow(
      /Corrupt event log for session s-gap: expected seq 2 got 3/,
    );
  });

  it("drops exact idempotent duplicates ignoring key order and undefined properties", () => {
    const events: SessionEvent[] = [
      { seq: 0, type: "turn/start", time: 1, data: {} },
      {
        seq: 1,
        type: "turn/end",
        time: 2,
        data: { reason: "completed", extra: undefined } as unknown as { reason: "completed" },
      },
      { seq: 1, type: "turn/end", time: 99, data: { reason: "completed" } },
    ];
    const result = reconcileSessionEventSequence(events, "s-dup");
    expect(result.repaired).toBe(true);
    expect(result.events.map((e) => [e.seq, e.type, e.time])).toEqual([
      [0, "turn/start", 1],
      [1, "turn/end", 2],
    ]);
    expect(result.stats.droppedDuplicates).toBe(1);
    expect(result.stats.resequenced).toBe(0);
  });

  it("reconciles Order I: assistant + turn/end(completed) followed by stale turn/end(aborted) at colliding seq", () => {
    const events: SessionEvent[] = [
      { seq: 0, type: "user/message", time: 1, data: { message: userMsg("q") } },
      { seq: 1, type: "turn/start", time: 2, data: {} },
      { seq: 2, type: "assistant/message", time: 3, data: { message: assistantMsg("answer") } },
      { seq: 3, type: "turn/end", time: 4, data: { reason: "completed" } },
      { seq: 2, type: "turn/end", time: 5, data: { reason: "aborted" } },
    ];
    const result = reconcileSessionEventSequence(events, "s-order1");
    expect(result.repaired).toBe(true);
    expect(result.events.map((e) => [e.seq, e.type])).toEqual([
      [0, "user/message"],
      [1, "turn/start"],
      [2, "assistant/message"],
      [3, "turn/end"],
    ]);
    expect(result.stats.droppedRedundantTurnEnds).toBe(1);
  });

  it("reconciles Order II: assistant followed by turn/end(aborted) at same seq by resequencing turn/end", () => {
    const events: SessionEvent[] = [
      { seq: 0, type: "user/message", time: 1, data: { message: userMsg("q") } },
      { seq: 1, type: "turn/start", time: 2, data: {} },
      { seq: 2, type: "assistant/message", time: 3, data: { message: assistantMsg("answer") } },
      { seq: 2, type: "turn/end", time: 4, data: { reason: "aborted" } },
    ];
    const result = reconcileSessionEventSequence(events, "s-order2");
    expect(result.repaired).toBe(true);
    expect(result.events.map((e) => [e.seq, e.type])).toEqual([
      [0, "user/message"],
      [1, "turn/start"],
      [2, "assistant/message"],
      [3, "turn/end"],
    ]);
    expect(result.stats.resequenced).toBe(1);
  });

  it("reconciles Order III: stale turn/end(aborted) replaced when real assistant + turn/end(completed) follow", () => {
    const events: SessionEvent[] = [
      { seq: 0, type: "user/message", time: 1, data: { message: userMsg("q") } },
      { seq: 1, type: "turn/start", time: 2, data: {} },
      { seq: 2, type: "turn/end", time: 3, data: { reason: "aborted" } },
      { seq: 2, type: "assistant/message", time: 4, data: { message: assistantMsg("real reply") } },
      { seq: 3, type: "turn/end", time: 5, data: { reason: "completed" } },
    ];
    const result = reconcileSessionEventSequence(events, "s-order3");
    expect(result.repaired).toBe(true);
    expect(result.events.map((e) => [e.seq, e.type])).toEqual([
      [0, "user/message"],
      [1, "turn/start"],
      [2, "assistant/message"],
      [3, "turn/end"],
    ]);
    expect(result.events[3].type === "turn/end" && result.events[3].data.reason).toBe("completed");
    expect(result.stats.droppedRedundantTurnEnds).toBe(1);
  });

  it("preserves Turn 1 closure when a late event collides with an earlier turn/end(aborted) after Turn 2 started", () => {
    const events: SessionEvent[] = [
      { seq: 0, type: "user/message", time: 1, data: { message: userMsg("t1") } },
      { seq: 1, type: "turn/start", time: 2, data: {} },
      { seq: 2, type: "turn/end", time: 3, data: { reason: "aborted" } },
      { seq: 3, type: "user/message", time: 4, data: { message: userMsg("t2") } },
      { seq: 4, type: "turn/start", time: 5, data: {} },
      { seq: 5, type: "assistant/message", time: 6, data: { message: assistantMsg("r2") } },
      { seq: 6, type: "turn/end", time: 7, data: { reason: "completed" } },
      { seq: 2, type: "assistant/message", time: 8, data: { message: assistantMsg("late r1") } },
    ];
    const result = reconcileSessionEventSequence(events, "s-cross-turn");
    expect(result.repaired).toBe(true);
    expect(result.events.map((e) => [e.seq, e.type])).toEqual([
      [0, "user/message"],
      [1, "turn/start"],
      [2, "assistant/message"],
      [3, "turn/end"],
      [4, "user/message"],
      [5, "turn/start"],
      [6, "assistant/message"],
      [7, "turn/end"],
    ]);
  });

  it("keeps turn/withdrawn and compaction/applied boundaries intact when late events collide with turn/end(aborted)", () => {
    const withdrawnEvents: SessionEvent[] = [
      { seq: 0, type: "user/message", time: 1, data: { message: userMsg("t1") } },
      { seq: 1, type: "turn/start", time: 2, data: {} },
      { seq: 2, type: "turn/end", time: 3, data: { reason: "aborted" } },
      { seq: 3, type: "turn/withdrawn", time: 4, data: { seq: 0 } },
      { seq: 2, type: "assistant/message", time: 5, data: { message: assistantMsg("late") } },
      { seq: 2, type: "turn/end", time: 6, data: { reason: "completed" } },
    ];
    const withdrawnResult = reconcileSessionEventSequence(withdrawnEvents, "s-boundary-withdrawn");
    expect(withdrawnResult.repaired).toBe(true);
    expect(withdrawnResult.events.map((e) => [e.seq, e.type])).toEqual([
      [0, "user/message"],
      [1, "turn/start"],
      [2, "assistant/message"],
      [3, "turn/end"],
      [4, "turn/withdrawn"],
    ]);
    expect(
      withdrawnResult.events[3].type === "turn/end" && withdrawnResult.events[3].data.reason,
    ).toBe("completed");
  });

  it("moves upgraded turn/end to the tail when non-turn/end events of the same turn follow it", () => {
    const events: SessionEvent[] = [
      { seq: 0, type: "user/message", time: 1, data: { message: userMsg("t1") } },
      { seq: 1, type: "turn/start", time: 2, data: {} },
      { seq: 2, type: "assistant/message", time: 3, data: { message: assistantMsg("a") } },
      { seq: 3, type: "turn/end", time: 4, data: { reason: "aborted" } },
      { seq: 2, type: "assistant/message", time: 5, data: { message: assistantMsg("b") } },
      { seq: 3, type: "turn/end", time: 6, data: { reason: "completed" } },
    ];
    const result = reconcileSessionEventSequence(events, "s-upgrade-tail");
    expect(result.repaired).toBe(true);
    expect(result.events.map((e) => [e.seq, e.type])).toEqual([
      [0, "user/message"],
      [1, "turn/start"],
      [2, "assistant/message"],
      [3, "assistant/message"],
      [4, "turn/end"],
    ]);
    expect(result.events[4].type === "turn/end" && result.events[4].data.reason).toBe("completed");
  });

  it("drops redundant non-aborted turn/end when turn is already closed", () => {
    const events: SessionEvent[] = [
      { seq: 0, type: "user/message", time: 1, data: { message: userMsg("t1") } },
      { seq: 1, type: "turn/start", time: 2, data: {} },
      { seq: 2, type: "assistant/message", time: 3, data: { message: assistantMsg("a") } },
      { seq: 3, type: "turn/end", time: 4, data: { reason: "completed" } },
      { seq: 2, type: "turn/end", time: 5, data: { reason: "error" } },
    ];
    const result = reconcileSessionEventSequence(events, "s-redundant-error-end");
    expect(result.repaired).toBe(true);
    expect(result.events.map((e) => [e.seq, e.type])).toEqual([
      [0, "user/message"],
      [1, "turn/start"],
      [2, "assistant/message"],
      [3, "turn/end"],
    ]);
    expect(result.stats.droppedRedundantTurnEnds).toBe(1);
  });

  it("preserves both distinct content events on same seq and progressively remaps control event refs", () => {
    const events: SessionEvent[] = [
      { seq: 0, type: "user/message", time: 1, data: { message: userMsg("u1") } },
      { seq: 1, type: "turn/start", time: 2, data: {} },
      { seq: 2, type: "tool/result", time: 3, data: { message: toolResultMsg("tc1", "interrupted", true) } },
      { seq: 2, type: "tool/result", time: 4, data: { message: toolResultMsg("tc1", "actual result", false) } },
      { seq: 3, type: "assistant/message", time: 5, data: { message: assistantMsg("reply") } },
      { seq: 4, type: "turn/end", time: 6, data: { reason: "completed" } },
      {
        seq: 5,
        type: "compaction/applied",
        time: 7,
        data: { anchorSeq: 3, digestContent: "summary", excludedSeqs: [2] },
      },
      { seq: 6, type: "turn/retried", time: 8, data: { abandonedSeqs: [3] } },
      { seq: 7, type: "turn/withdrawn", time: 9, data: { seq: 0 } },
      { seq: 3, type: "assistant/message", time: 10, data: { message: assistantMsg("very late reply") } },
    ];
    const result = reconcileSessionEventSequence(events, "s-remap");
    expect(result.repaired).toBe(true);
    expect(result.events.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

    const compaction = result.events[6];
    expect(compaction.type).toBe("compaction/applied");
    if (compaction.type === "compaction/applied") {
      expect(compaction.data.anchorSeq).toBe(4);
      expect(compaction.data.excludedSeqs).toEqual([2, 3]);
    }

    const retried = result.events[7];
    expect(retried.type).toBe("turn/retried");
    if (retried.type === "turn/retried") {
      expect(retried.data.abandonedSeqs).toEqual([4]);
    }

    const withdrawn = result.events[8];
    expect(withdrawn.type).toBe("turn/withdrawn");
    if (withdrawn.type === "turn/withdrawn") {
      expect(withdrawn.data.seq).toBe(0);
    }
  });

  it("handles missing excludedSeqs defensively on legacy compaction/applied events", () => {
    const events: SessionEvent[] = [
      { seq: 0, type: "user/message", time: 1, data: { message: userMsg("u1") } },
      { seq: 0, type: "user/message", time: 2, data: { message: userMsg("u2") } },
      {
        seq: 1,
        type: "compaction/applied",
        time: 3,
        data: { anchorSeq: 0, digestContent: "digest" } as unknown as {
          anchorSeq: number;
          digestContent: string;
          excludedSeqs: number[];
        },
      },
    ];
    const result = reconcileSessionEventSequence(events, "s-legacy-compaction");
    expect(result.repaired).toBe(true);
    const compaction = result.events[2];
    expect(compaction.type).toBe("compaction/applied");
    if (compaction.type === "compaction/applied") {
      expect(compaction.data.anchorSeq).toBe(1);
      expect(compaction.data.excludedSeqs).toEqual([]);
    }
  });

  it("detects non-monotonic sequences with hasNonMonotonicSeq", () => {
    const monotonic: SessionEvent[] = [
      { seq: 0, type: "turn/start", time: 1, data: {} },
      { seq: 1, type: "turn/end", time: 2, data: { reason: "completed" } },
    ];
    const duplicate: SessionEvent[] = [
      { seq: 0, type: "turn/start", time: 1, data: {} },
      { seq: 0, type: "turn/end", time: 2, data: { reason: "aborted" } },
    ];
    expect(hasNonMonotonicSeq(monotonic)).toBe(false);
    expect(hasNonMonotonicSeq(monotonic, 0)).toBe(true);
    expect(hasNonMonotonicSeq(duplicate)).toBe(true);
  });
});
