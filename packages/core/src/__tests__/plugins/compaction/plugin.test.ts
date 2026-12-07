import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { compactionPlugin } from "../../../plugins/compaction/index.js";
import { buildSummaryInstruction, computeSummaryTokenBudget } from "../../../plugins/compaction/summarize.js";
import {
  TEST_AGENT_PROFILE,
  agentStore,
  assistantEvent,
  assistantMessage,
  seedEvents,
  userEvent,
} from "../../host/sessions-helpers.js";
import { openHarness, warnings, type Harness } from "../../host/plugins-helpers.js";

const SUMMARY =
  "用户正在构建一个完整的魔法世界观体系，已决定把魔法体系的设定文档统一存放在 docs/magic.md 中，后续所有设定补充都要追加到该文件，并优先完善元素系统与势力关系。";

const withUsage = (text: string, totalTokens: number, stopReason: "stop" | "error" = "stop"): AssistantMessage => {
  const message = assistantMessage(text, stopReason);
  return { ...message, usage: { ...message.usage!, totalTokens } } as AssistantMessage;
};

interface CompactionHarness extends Harness {
  readonly sessionId: string;
}

let harness: Harness | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await harness?.close();
  harness = undefined;
});

async function boot(options: {
  readonly window: number | null;
  readonly responses: readonly AssistantMessage[];
  readonly totalTokens: number;
  readonly plugin?: boolean;
}): Promise<CompactionHarness> {
  harness = await openHarness({
    plugins: options.plugin === false ? [] : [compactionPlugin],
    profile: TEST_AGENT_PROFILE,
  });
  const h = harness;
  h.stubs.resolve.mockImplementation((modelId: string) => {
    const slash = modelId.indexOf("/");
    return {
      id: slash >= 0 ? modelId.slice(slash + 1) : modelId,
      provider: slash >= 0 ? modelId.slice(0, slash) : modelId,
      maxOutputTokens: null,
      ...(options.window === null ? {} : { contextWindow: options.window }),
    };
  });
  const store = agentStore(h.opened, h.agentId).sessions;
  const sessionId = await store.createSession();
  await seedEvents(
    store,
    sessionId,
    Array.from({ length: 25 }, (_, i) => [userEvent(`turn ${i} with some text`), assistantEvent(`reply ${i} with some text`)]).flat(),
  );
  await h.sessions().restoreSession(h.agentId, sessionId);
  h.stubs.scripted([withUsage("done", options.totalTokens), ...options.responses]);
  return Object.assign(h, { sessionId });
}

const eventTypes = async (h: Harness, sessionId: string) =>
  (await h.sessions().readSessionEventsAfter(h.agentId, sessionId, -1, 500)).map((event) => event.type);

const compactionEvent = async (h: Harness, sessionId: string) =>
  (await h.sessions().readSessionEventsAfter(h.agentId, sessionId, -1, 500)).find(
    (event) => event.type === "compaction/applied",
  );

describe("compactionPlugin on agent/turn/after", () => {
  it("applies an LLM digest requested through turn.summarize and restarts the context from it", async () => {
    const h = await boot({ window: 10_000, totalTokens: 8_000, responses: [assistantMessage(SUMMARY)] });

    await h.sessions().sendMessage(h.sessionId, "hello", [], () => {});

    const applied = await compactionEvent(h, h.sessionId);
    expect(applied?.type).toBe("compaction/applied");
    if (applied?.type !== "compaction/applied") throw new Error("missing compaction event");
    expect(applied.data.digestSource).toBe("llm");
    expect(applied.data.digestContent).toBe(SUMMARY);
    expect(applied.data.excludedSeqs).toEqual([]);
    expect((await eventTypes(h, h.sessionId)).slice(-5)).toEqual([
      "user/message",
      "turn/start",
      "assistant/message",
      "turn/end",
      "compaction/applied",
    ]);
    expect(await h.sessions().getSessionHistory(h.agentId, h.sessionId)).toHaveLength(52);
  });

  it("sends the summary through the base stream function with the computed budget", async () => {
    const h = await boot({ window: 10_000, totalTokens: 8_000, responses: [assistantMessage(SUMMARY)] });
    const recording = h.stubs.recording([withUsage("done", 8_000), assistantMessage(SUMMARY)]);

    await h.sessions().sendMessage(h.sessionId, "hello", [], () => {});

    const calls = recording.calls();
    expect(calls).toHaveLength(2);
    const summary = calls[1];
    expect(summary.options).toMatchObject({ sessionId: h.sessionId, maxTokens: computeSummaryTokenBudget(8_000) });
    expect(summary.model).toMatchObject({ id: "gpt-4o", provider: "openai" });
    expect(summary.messages.at(-1)).toMatchObject({ role: "user", content: buildSummaryInstruction(computeSummaryTokenBudget(8_000)) });
    expect(summary.messages[0]).toMatchObject({ role: "system" });
    expect(summary.messages).toHaveLength(54);
  });

  it("the next request starts from the digest and keeps only the recent tail", async () => {
    const h = await boot({ window: 10_000, totalTokens: 8_000, responses: [] });
    const recording = h.stubs.recording([
      withUsage("done", 8_000),
      assistantMessage(SUMMARY),
      withUsage("again", 8_000),
      assistantMessage(SUMMARY),
    ]);

    await h.sessions().sendMessage(h.sessionId, "hello", [], () => {});
    await h.sessions().sendMessage(h.sessionId, "again", [], () => {});

    const calls = recording.calls();
    expect(calls).toHaveLength(4);
    expect(calls[0].messages).toHaveLength(52);
    expect(calls[1].messages.at(-1)).toMatchObject({ role: "user", content: buildSummaryInstruction(1500) });
    expect(calls[2].messages).toHaveLength(43);
    expect(calls[2].messages[0]).toMatchObject({ role: "system" });
    expect(calls[2].messages.at(-1)).toMatchObject({ role: "user" });
    expect(JSON.stringify(calls[2].messages.at(-1))).toContain("again");
    expect(JSON.stringify(calls[2].messages[1])).toContain("<compaction-digest");
    expect(JSON.stringify(calls[2].messages[1])).toContain(SUMMARY);
    expect(await h.sessions().getSessionHistory(h.agentId, h.sessionId)).toHaveLength(54);
    expect(
      (await h.sessions().readSessionEventsAfter(h.agentId, h.sessionId, -1, 500)).filter(
        (event) => event.type === "compaction/applied",
      ),
    ).toHaveLength(2);
  });

  it("falls back to the mechanical digest at the hard limit when the summary is unavailable", async () => {
    const h = await boot({ window: 8_500, totalTokens: 8_000, responses: [assistantMessage("partial", "error")] });

    await h.sessions().sendMessage(h.sessionId, "hello", [], () => {});

    const applied = await compactionEvent(h, h.sessionId);
    expect(applied?.type).toBe("compaction/applied");
    if (applied?.type !== "compaction/applied") throw new Error("missing compaction event");
    expect(applied.data.digestSource).toBe("mechanical");
    expect(applied.data.digestContent).toContain("[user]: turn 0 with some text");
    expect(applied.data.digestContent).not.toContain("<compaction-digest");
    expect(warnings(h.entries).some((text) => text.includes("llm summary unavailable"))).toBe(false);
  });

  it("skips compaction below the hard limit when the summary is unavailable", async () => {
    const h = await boot({ window: 10_000, totalTokens: 8_000, responses: [assistantMessage("partial", "error")] });

    await h.sessions().sendMessage(h.sessionId, "hello", [], () => {});

    expect(await compactionEvent(h, h.sessionId)).toBeUndefined();
    expect(warnings(h.entries).some((text) => text.includes("llm summary unavailable"))).toBe(true);
    expect(await h.sessions().getSessionHistory(h.agentId, h.sessionId)).toHaveLength(52);
  });

  it("does nothing under the threshold", async () => {
    const h = await boot({ window: 200_000, totalTokens: 8_000, responses: [] });
    const recording = h.stubs.recording([withUsage("done", 8_000)]);

    await h.sessions().sendMessage(h.sessionId, "hello", [], () => {});

    expect(await compactionEvent(h, h.sessionId)).toBeUndefined();
    expect(recording.calls()).toHaveLength(1);
    expect(warnings(h.entries)).toEqual([]);
  });

  it("treats an unresolved context window as 32768 tokens", async () => {
    const quiet = await boot({ window: null, totalTokens: 8_000, responses: [] });
    const recording = quiet.stubs.recording([withUsage("done", 8_000)]);

    await quiet.sessions().sendMessage(quiet.sessionId, "hello", [], () => {});

    expect(await compactionEvent(quiet, quiet.sessionId)).toBeUndefined();
    expect(recording.calls()).toHaveLength(1);
    await quiet.close();
    harness = undefined;

    const busy = await boot({ window: null, totalTokens: 30_000, responses: [assistantMessage(SUMMARY)] });
    await busy.sessions().sendMessage(busy.sessionId, "hello", [], () => {});

    const applied = await compactionEvent(busy, busy.sessionId);
    expect(applied?.type).toBe("compaction/applied");
    if (applied?.type !== "compaction/applied") throw new Error("missing compaction event");
    expect(applied.data.digestSource).toBe("llm");
    expect((await busy.sessions().getSessionStatus(busy.agentId, busy.sessionId)).contextWindowLimit).toBeNull();
  });

  it("without the plugin a long session over the threshold is simply not compacted", async () => {
    const h = await boot({ window: 8_500, totalTokens: 8_000, responses: [], plugin: false });
    const recording = h.stubs.recording([withUsage("done", 8_000)]);

    await h.sessions().sendMessage(h.sessionId, "hello", [], () => {});

    expect(await compactionEvent(h, h.sessionId)).toBeUndefined();
    expect(recording.calls()).toHaveLength(1);
    expect(await h.sessions().getSessionHistory(h.agentId, h.sessionId)).toHaveLength(52);
  });
});
