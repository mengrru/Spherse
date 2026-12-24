import { describe, expect, it } from "vitest";
import type { ChatSessionEvent } from "@spherse/contracts";
import { applyPersistedEvents, reduceLiveEvents } from "./entry-reducer";
import { createEntryState } from "./entry-state";
import type { AgentEvent } from "./agent-event-parse";
import type { ChatEntry } from "./entry";

function sessionEvent(payload: object): ChatSessionEvent {
  return payload as unknown as ChatSessionEvent;
}

function liveSessionEvent(event: ChatSessionEvent): AgentEvent {
  return { type: "session_event", event };
}

function messageText(message: unknown): string {
  if (typeof message !== "object" || message === null) return "";
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as Array<{ type: string; text?: string }>)
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("");
}

function projection(entries: ChatEntry[]): string[] {
  return entries.map((entry) => {
    const seq = entry.seq ?? entry.id;
    if (entry.kind === "assistant") return `assistant#${seq}:${entry.text}`;
    if (entry.kind === "user") return `user#${seq}:${entry.text}`;
    return `${entry.kind}#${seq}`;
  });
}

interface GenerateOptions {
  tools: boolean;
  compaction: boolean;
}

interface GeneratedLog {
  events: ChatSessionEvent[];
  wire: AgentEvent[];
  abandoned: Set<number>;
  withdrawn: Array<[number, number]>;
}

function generateLog(random: () => number, options: GenerateOptions): GeneratedLog {
  const events: ChatSessionEvent[] = [];
  const wire: AgentEvent[] = [];
  const abandoned = new Set<number>();
  const withdrawn: Array<[number, number]> = [];
  let seq = 0;
  const turns = 1 + Math.floor(random() * 4);

  const pushFact = (event: ChatSessionEvent) => {
    events.push(event);
    wire.push(liveSessionEvent(event));
  };

  const pushAssistant = (text: string, streamCounter: { value: number }): { assistantSeq: number; toolSeq?: number } => {
    const assistantSeq = seq++;
    const streamId = `m${(streamCounter.value += 1)}`;
    const toolCallId = `tc${assistantSeq}`;
    const useTool = options.tools && random() < 0.5;
    const content: Array<Record<string, unknown>> = [{ type: "text", text }];
    if (useTool) {
      content.push({ type: "toolCall", id: toolCallId, name: "read_file", arguments: { path: "a" } });
    }
    wire.push(
      { type: "assistant_stream", streamId, text: "" },
      { type: "assistant_stream", streamId, text },
    );
    pushFact(sessionEvent({
      type: "assistant/message",
      seq: assistantSeq,
      time: assistantSeq,
      data: { message: { role: "assistant", content, timestamp: assistantSeq } },
    }));
    if (!useTool) return { assistantSeq };
    wire.push({ type: "tool_start", toolCallId, toolName: "read_file", args: { path: "a" } });
    const toolSeq = seq++;
    pushFact(sessionEvent({
      type: "tool/result",
      seq: toolSeq,
      time: toolSeq,
      data: {
        message: {
          role: "toolResult",
          toolCallId,
          content: [{ type: "text", text: `tr${toolSeq}` }],
          isError: false,
          timestamp: toolSeq,
        },
      },
    }));
    return { assistantSeq, toolSeq };
  };

  for (let turn = 0; turn < turns; turn++) {
    const turnStartSeq = seq++;
    pushFact(sessionEvent({ type: "turn/start", seq: turnStartSeq, time: turnStartSeq, data: {} }));
    const userSeq = seq++;
    pushFact(sessionEvent({
      type: "user/message",
      seq: userSeq,
      time: userSeq,
      data: { message: { role: "user", content: `q${userSeq}`, timestamp: userSeq } },
    }));

    const streamCounter = { value: 0 };
    const first = pushAssistant(`a${seq}`, streamCounter);
    const roll = random();
    if (roll < 0.25) {
      const abandonedSeqs = [first.assistantSeq, ...(first.toolSeq !== undefined ? [first.toolSeq] : [])];
      const retriedSeq = seq++;
      pushFact(sessionEvent({ type: "turn/retried", seq: retriedSeq, time: retriedSeq, data: { abandonedSeqs } }));
      for (const abandonedSeq of abandonedSeqs) abandoned.add(abandonedSeq);
      streamCounter.value = 0;
      pushAssistant(`r${seq}`, streamCounter);
    } else if (roll < 0.4) {
      const end = seq++;
      pushFact(sessionEvent({ type: "turn/withdrawn", seq: end, time: end, data: { seq: userSeq } }));
      withdrawn.push([userSeq, end]);
      break;
    }
    if (options.compaction && random() < 0.2) {
      const compactionSeq = seq++;
      pushFact(sessionEvent({
        type: "compaction/applied",
        seq: compactionSeq,
        time: compactionSeq,
        data: { anchorSeq: first.assistantSeq, digestContent: "digest", excludedSeqs: [] },
      }));
    }
  }
  return { events, wire, abandoned, withdrawn };
}

function expectedProjection(log: GeneratedLog): string[] {
  const isRemoved = (seq: number): boolean =>
    log.abandoned.has(seq) || log.withdrawn.some(([from, to]) => seq >= from && seq < to);
  const expected: string[] = [];
  for (const item of log.events) {
    if (isRemoved(item.seq)) continue;
    if (item.type === "user/message") expected.push(`user#${item.seq}:${messageText(item.data.message)}`);
    else if (item.type === "assistant/message") expected.push(`assistant#${item.seq}:${messageText(item.data.message)}`);
    else if (item.type === "tool/result") expected.push(`tool-result#${item.seq}`);
  }
  return expected;
}

function makeRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

describe("entry reducer protocol v2 properties", () => {
  it("chunked replay with duplicate batches equals full-log replay", () => {
    const random = makeRandom(7);
    for (let iteration = 0; iteration < 200; iteration++) {
      const log = generateLog(random, { tools: true, compaction: true });
      const full = applyPersistedEvents(createEntryState(), log.events, iteration);
      const expected = expectedProjection(log);

      let chunked = createEntryState();
      let index = 0;
      while (index < log.events.length) {
        const size = 1 + Math.floor(random() * 4);
        const batch = log.events.slice(index, index + size);
        chunked = applyPersistedEvents(chunked, batch, iteration);
        if (random() < 0.3) chunked = applyPersistedEvents(chunked, batch, iteration);
        index += size;
      }

      expect(projection(full.entries)).toEqual(expected);
      expect(projection(chunked.entries)).toEqual(expected);
      expect(chunked.cursor).toBe(full.cursor);
      expect(chunked.entries).toHaveLength(full.entries.length);
    }
  });

  it("live wire events and replay produce the same projection and cursor unconditionally", () => {
    const random = makeRandom(11);
    let sawWithdrawn = false;
    for (let iteration = 0; iteration < 200; iteration++) {
      const log = generateLog(random, { tools: true, compaction: true });
      if (log.withdrawn.length > 0) sawWithdrawn = true;
      const replayed = applyPersistedEvents(createEntryState(), log.events, iteration);
      const live = reduceLiveEvents(createEntryState(), log.wire, iteration);

      expect(projection(live.entries)).toEqual(projection(replayed.entries));
      expect(live.entries).toHaveLength(replayed.entries.length);
      expect(live.cursor).toBe(replayed.cursor);
    }
    expect(sawWithdrawn).toBe(true);
  });

  it("never keeps entries inside withdrawn or abandoned seq ranges", () => {
    const random = makeRandom(23);
    for (let iteration = 0; iteration < 200; iteration++) {
      const log = generateLog(random, { tools: true, compaction: true });
      const state = applyPersistedEvents(createEntryState(), log.events, iteration);
      const isRemoved = (seq: number): boolean =>
        log.abandoned.has(seq) || log.withdrawn.some(([from, to]) => seq >= from && seq < to);
      for (const entry of state.entries) {
        if (entry.seq !== undefined) expect(isRemoved(entry.seq)).toBe(false);
      }
      for (const entry of state.entries) {
        if (entry.kind !== "tool-result") continue;
        expect(entry.ownerId).toBeDefined();
      }
      expect(state.cursor).toBe(log.events[log.events.length - 1].seq);
    }
  });

  it("keeps compacted entries visible and only advances the cursor", () => {
    const random = makeRandom(29);
    let sawCompaction = false;
    for (let iteration = 0; iteration < 200; iteration++) {
      const log = generateLog(random, { tools: true, compaction: true });
      if (log.events.some((item) => item.type === "compaction/applied")) sawCompaction = true;
      const state = applyPersistedEvents(createEntryState(), log.events, iteration);
      expect(projection(state.entries)).toEqual(expectedProjection(log));
      expect(state.cursor).toBe(log.events[log.events.length - 1].seq);
    }
    expect(sawCompaction).toBe(true);
  });

  it("is idempotent when the full log is applied twice", () => {
    const random = makeRandom(31);
    for (let iteration = 0; iteration < 100; iteration++) {
      const log = generateLog(random, { tools: true, compaction: true });
      const once = applyPersistedEvents(createEntryState(), log.events, iteration);
      const twice = applyPersistedEvents(once, log.events, iteration);
      expect(twice).toStrictEqual(once);
    }
  });
});
