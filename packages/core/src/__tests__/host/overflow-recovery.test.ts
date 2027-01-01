import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, StreamFn } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { attachmentsPlugin } from "../../plugins/attachments/index.js";
import { compactionPlugin } from "../../plugins/compaction/index.js";
import { fsPlugin } from "../../plugins/fs/index.js";
import type { Context as Ctx } from "../../cordis.js";
import type { TurnStart } from "../../services/session/events.js";
import { TOOL_OUTPUTS_DIR } from "../../store/tool-output-store.js";
import { MAX_OVERFLOW_RECOVERIES } from "../../services/session/turn-runner.js";
import {
  TEST_AGENT_PROFILE,
  agentStore,
  assistantEvent,
  assistantMessage,
  seedEvents,
  toolCallMessage,
  userEvent,
} from "./sessions-helpers.js";
import { fakeTool, openHarness, pluginOf, type Harness } from "./plugins-helpers.js";

const SUMMARY =
  "用户正在推进一个复杂项目的排查与重构工作，已核实关键配置文件和日志定位点，接下来需要继续基于最新上下文给出修复方案。";

function overflowErrorMessage(text = "prompt is too long: 150000 tokens > 128000 maximum"): AssistantMessage {
  return {
    ...assistantMessage("", "error"),
    errorMessage: text,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

function withUsage(
  msg: AssistantMessage,
  usage: { input: number; output: number; cacheRead?: number; totalTokens?: number },
): AssistantMessage {
  const cacheRead = usage.cacheRead ?? 0;
  return {
    ...msg,
    usage: {
      input: usage.input,
      output: usage.output,
      cacheRead,
      cacheWrite: 0,
      totalTokens: usage.totalTokens ?? usage.input + usage.output + cacheRead,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

function makeModelResolver(contextWindow: number) {
  return (modelId: string) => {
    const slash = modelId.indexOf("/");
    return {
      id: slash >= 0 ? modelId.slice(slash + 1) : modelId,
      provider: slash >= 0 ? modelId.slice(0, slash) : modelId,
      api: "openai-completions",
      contextWindow,
      maxTokens: 4096,
    };
  };
}

function streamingResponse(events: Array<{ type: string; partial?: AssistantMessage; error?: AssistantMessage }>, finalMsg: AssistantMessage) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const evt of events) {
        yield evt;
      }
    },
    result: async () => finalMsg,
  };
}

describe("overflow recovery, pre-turn compaction, and global tool output guard", () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    await harness?.close();
    harness = undefined;
  });

  it("recovers transparently from HTTP context overflow without polluting SessionEventLog or flashing error events", async () => {
    harness = await openHarness({
      plugins: [compactionPlugin],
      profile: TEST_AGENT_PROFILE,
    });
    const h = harness;
    h.stubs.resolve.mockImplementation(makeModelResolver(10_000));

    const store = agentStore(h.opened, h.agentId).sessions;
    const sessionId = await store.createSession();
    await seedEvents(store, sessionId, [
      userEvent("turn 1 " + "a".repeat(2_000)),
      assistantEvent("reply 1 " + "b".repeat(2_000)),
      userEvent("turn 2 " + "c".repeat(2_000)),
      assistantEvent("reply 2 " + "d".repeat(2_000)),
    ]);
    await h.sessions().restoreSession(h.agentId, sessionId);

    const recording = h.stubs.recording([
      overflowErrorMessage(),
      assistantMessage(SUMMARY),
      assistantMessage("recovered answer"),
    ]);

    const emitted: AgentEvent[] = [];
    await h.sessions().sendMessage(sessionId, "turn 3 question", [], (evt) => {
      if ("type" in evt) emitted.push(evt as AgentEvent);
    });

    expect(recording.calls()).toHaveLength(3);
    expect(emitted.filter((e) => e.type === "agent_start")).toHaveLength(1);
    expect(emitted.filter((e) => e.type === "agent_end")).toHaveLength(1);
    const assistantEnds = emitted.filter(
      (e) => e.type === "message_end" && (e.message as { role?: string }).role === "assistant",
    );
    expect(assistantEnds).toHaveLength(1);
    expect((assistantEnds[0] as Extract<AgentEvent, { type: "message_end" }>).message).toMatchObject({
      role: "assistant",
      stopReason: "stop",
    });

    const events = await h.sessions().readSessionEventsAfter(h.agentId, sessionId, -1, 100);
    const tailTypes = events.slice(4).map((e) => e.type);
    expect(tailTypes).toEqual([
      "user/message",
      "turn/start",
      "compaction/applied",
      "assistant/message",
      "turn/end",
    ]);
    const history = await h.sessions().getSessionHistory(h.agentId, sessionId);
    expect(history.some((m) => (m as { stopReason?: string }).stopReason === "error")).toBe(false);
    expect(JSON.stringify(recording.calls()[2].messages)).toContain("<compaction-digest");
  });

  it("handles degraded overflow (partial delta already streamed) cleanly via turn/retried without duplicate turn/end", async () => {
    harness = await openHarness({
      plugins: [compactionPlugin],
      profile: TEST_AGENT_PROFILE,
    });
    const h = harness;
    h.stubs.resolve.mockImplementation(makeModelResolver(10_000));

    const store = agentStore(h.opened, h.agentId).sessions;
    const sessionId = await store.createSession();
    await seedEvents(store, sessionId, [
      userEvent("turn 1 " + "a".repeat(2_000)),
      assistantEvent("reply 1 " + "b".repeat(2_000)),
      userEvent("turn 2 " + "c".repeat(2_000)),
      assistantEvent("reply 2 " + "d".repeat(2_000)),
    ]);
    await h.sessions().restoreSession(h.agentId, sessionId);

    const partial = assistantMessage("partial...");
    const overflowErr = overflowErrorMessage();
    const summaryMsg = assistantMessage(SUMMARY);
    const recoveredMsg = assistantMessage("recovered after degraded stream");

    let call = 0;
    h.stubs.streamFn((() => {
      call += 1;
      if (call === 1) {
        return streamingResponse(
          [
            { type: "start", partial },
            { type: "text_delta", partial },
            { type: "error", error: overflowErr },
          ],
          overflowErr,
        );
      }
      if (call === 2) {
        return streamingResponse([{ type: "done" }], summaryMsg);
      }
      return streamingResponse([{ type: "done" }], recoveredMsg);
    }) as unknown as StreamFn);

    const emitted: AgentEvent[] = [];
    await h.sessions().sendMessage(sessionId, "turn 3", [], (evt) => {
      if ("type" in evt) emitted.push(evt as AgentEvent);
    });

    expect(call).toBe(3);
    expect(emitted.filter((e) => e.type === "agent_start")).toHaveLength(1);
    expect(emitted.filter((e) => e.type === "agent_end")).toHaveLength(1);

    const events = await h.sessions().readSessionEventsAfter(h.agentId, sessionId, -1, 100);
    const tailTypes = events.slice(4).map((e) => e.type);
    expect(tailTypes).toEqual([
      "user/message",
      "turn/start",
      "assistant/message",
      "compaction/applied",
      "turn/retried",
      "assistant/message",
      "turn/end",
    ]);
    expect(events.filter((e) => e.type === "turn/end")).toHaveLength(1);
    const history = await h.sessions().getSessionHistory(h.agentId, sessionId);
    expect(history.some((m) => (m as { stopReason?: string }).stopReason === "error")).toBe(false);
  });

  it("stops retrying and surfaces provider error when context cannot shrink further, keeping retryLastTurn working", async () => {
    harness = await openHarness({
      plugins: [compactionPlugin],
      profile: TEST_AGENT_PROFILE,
    });
    const h = harness;
    h.stubs.resolve.mockImplementation(makeModelResolver(10_000));
    const sessionId = await h.sessions().createSession(h.agentId);

    const recording = h.stubs.recording([overflowErrorMessage(), assistantMessage("after manual retry")]);

    const emitted: AgentEvent[] = [];
    await h.sessions().sendMessage(sessionId, "single huge user prompt", [], (evt) => {
      if ("type" in evt) emitted.push(evt as AgentEvent);
    });

    expect(recording.calls()).toHaveLength(1);
    expect(emitted.filter((e) => e.type === "agent_end")).toHaveLength(1);
    const history = await h.sessions().getSessionHistory(h.agentId, sessionId);
    expect(history[history.length - 1]).toMatchObject({ role: "assistant", stopReason: "error" });

    await h.sessions().retryLastTurn(sessionId, () => {});
    const historyAfterRetry = await h.sessions().getSessionHistory(h.agentId, sessionId);
    expect(historyAfterRetry[historyAfterRetry.length - 1]).toMatchObject({
      role: "assistant",
      stopReason: "stop",
    });
  });

  it("preserves retryLastTurn after a non-overflow error even when context exceeds 90%", async () => {
    harness = await openHarness({
      plugins: [compactionPlugin],
      profile: TEST_AGENT_PROFILE,
    });
    const h = harness;
    h.stubs.resolve.mockImplementation(makeModelResolver(10_000));

    const store = agentStore(h.opened, h.agentId).sessions;
    const sessionId = await store.createSession();
    await seedEvents(store, sessionId, [
      userEvent("turn 1"),
      assistantEvent("reply 1", {
        usage: { input: 6_000, output: 200, cacheRead: 0, cacheWrite: 0, totalTokens: 6_200 },
      }),
      userEvent("turn 2"),
      assistantEvent("reply 2", {
        usage: { input: 7_500, output: 200, cacheRead: 0, cacheWrite: 0, totalTokens: 7_700 },
      }),
    ]);
    await h.sessions().restoreSession(h.agentId, sessionId);

    h.stubs.scripted([assistantMessage("", "error"), assistantMessage("recovered on manual retry")]);
    await h.sessions().sendMessage(sessionId, "turn 3", [], () => {});

    const eventsAfterFail = await h.sessions().readSessionEventsAfter(h.agentId, sessionId, -1, 100);
    expect(eventsAfterFail.some((e) => e.type === "compaction/applied")).toBe(false);

    await expect(h.sessions().retryLastTurn(sessionId, () => {})).resolves.toBeUndefined();
    const history = await h.sessions().getSessionHistory(h.agentId, sessionId);
    expect(history[history.length - 1]).toMatchObject({ role: "assistant", stopReason: "stop" });
  });

  it("handles Case 2 silent overflow by preserving the reply and compacting once at turn end", async () => {
    harness = await openHarness({
      plugins: [compactionPlugin],
      profile: TEST_AGENT_PROFILE,
    });
    const h = harness;
    h.stubs.resolve.mockImplementation(makeModelResolver(10_000));

    const store = agentStore(h.opened, h.agentId).sessions;
    const sessionId = await store.createSession();
    await seedEvents(store, sessionId, [
      userEvent("u1 " + "a".repeat(2_000)),
      assistantEvent("a1 " + "b".repeat(2_000)),
      userEvent("u2 " + "c".repeat(2_000)),
      assistantEvent("a2 " + "d".repeat(2_000)),
    ]);
    await h.sessions().restoreSession(h.agentId, sessionId);

    const silentOverflowReply = withUsage(assistantMessage("valid final reply"), {
      input: 11_000,
      output: 200,
    });
    const recording = h.stubs.recording([silentOverflowReply, assistantMessage(SUMMARY)]);

    await h.sessions().sendMessage(sessionId, "u3", [], () => {});

    expect(recording.calls()).toHaveLength(2);
    const events = await h.sessions().readSessionEventsAfter(h.agentId, sessionId, -1, 100);
    const compactions = events.filter((e) => e.type === "compaction/applied");
    expect(compactions).toHaveLength(1);
    const history = await h.sessions().getSessionHistory(h.agentId, sessionId);
    expect(history[history.length - 1]).toMatchObject({
      role: "assistant",
      content: [{ type: "text", text: "valid final reply" }],
    });
  });

  it("runs pre-turn compaction via prepareRequest while preserving dynamic namespace tools", async () => {
    const dynPlugin = pluginOf("dyn-tools", (ctx: Ctx) => {
      ctx.on("agent/turn/before", (_scope, turn: TurnStart) => {
        turn.tools.replaceNamespace("mcp__", [fakeTool("mcp__demo__ping")]);
      });
    });
    harness = await openHarness({
      plugins: [compactionPlugin, dynPlugin],
      profile: TEST_AGENT_PROFILE,
    });
    const h = harness;
    h.stubs.resolve.mockImplementation(makeModelResolver(10_000));

    const store = agentStore(h.opened, h.agentId).sessions;
    const sessionId = await store.createSession();
    await seedEvents(store, sessionId, [
      userEvent("u1 " + "a".repeat(6_000)),
      assistantEvent("a1 " + "b".repeat(6_000), {
        usage: { input: 8_800, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 8_900 },
      }),
      userEvent("u2 " + "c".repeat(6_000)),
      assistantEvent("a2 " + "d".repeat(6_000), {
        usage: { input: 9_100, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 9_200 },
      }),
    ]);
    await h.sessions().restoreSession(h.agentId, sessionId);

    const recording = h.stubs.recording([assistantMessage(SUMMARY), assistantMessage("answered after pre-turn compact")]);

    await h.sessions().sendMessage(sessionId, "u3", [], () => {});

    expect(recording.calls()).toHaveLength(2);
    const mainRequest = recording.calls()[1];
    expect(JSON.stringify(mainRequest.messages)).toContain("<compaction-digest");
    expect(JSON.stringify(mainRequest.messages[0])).toContain("mcp__demo__ping");
  });

  it("cancels in-flight recovery summarize immediately on abort and writes a single aborted turn/end", async () => {
    harness = await openHarness({
      plugins: [compactionPlugin],
      profile: TEST_AGENT_PROFILE,
    });
    const h = harness;
    h.stubs.resolve.mockImplementation(makeModelResolver(10_000));

    const store = agentStore(h.opened, h.agentId).sessions;
    const sessionId = await store.createSession();
    await seedEvents(store, sessionId, [
      userEvent("u1 " + "a".repeat(2_000)),
      assistantEvent("a1 " + "b".repeat(2_000)),
      userEvent("u2 " + "c".repeat(2_000)),
      assistantEvent("a2 " + "d".repeat(2_000)),
    ]);
    await h.sessions().restoreSession(h.agentId, sessionId);

    let summarizeSignalAborted = false;
    let resolveSummarizeStarted!: () => void;
    const summarizeStarted = new Promise<void>((r) => {
      resolveSummarizeStarted = r;
    });

    let call = 0;
    h.stubs.streamFn(((_model: unknown, _ctx: unknown, options?: { signal?: AbortSignal }) => {
      call += 1;
      if (call === 1) {
        const err = overflowErrorMessage();
        return streamingResponse([{ type: "error", error: err }], err);
      }
      resolveSummarizeStarted();
      return {
        async *[Symbol.asyncIterator]() {},
        result: () =>
          new Promise<AssistantMessage>((resolve) => {
            if (options?.signal?.aborted) {
              summarizeSignalAborted = true;
              resolve(assistantMessage("", "aborted"));
              return;
            }
            options?.signal?.addEventListener(
              "abort",
              () => {
                summarizeSignalAborted = true;
                resolve(assistantMessage("", "aborted"));
              },
              { once: true },
            );
          }),
      };
    }) as unknown as StreamFn);

    const turnPromise = h.sessions().sendMessage(sessionId, "u3", [], () => {});
    await summarizeStarted;
    h.sessions().abortSession(sessionId);
    await turnPromise;

    expect(summarizeSignalAborted).toBe(true);
    const events = await h.sessions().readSessionEventsAfter(h.agentId, sessionId, -1, 100);
    const turnEnds = events.filter((e) => e.type === "turn/end");
    expect(turnEnds).toHaveLength(1);
    expect(turnEnds[0].data).toEqual({ reason: "aborted" });
  });

  it("guards oversized tool output via afterToolCall, spills to .spherse/tmp, and preserves details", async () => {
    const bigLines = Array.from({ length: 1_500 }, (_, i) => `log-${i + 1}: ${"z".repeat(40)}`).join("\n");
    const bigToolPlugin = pluginOf("big-tool", (ctx: Ctx) => {
      ctx.on("agent/tools", (_scope, tools) => {
        tools.push(
          fakeTool("big_dump", async () => ({
            content: [{ type: "text", text: bigLines }],
            details: { cardType: "custom", marker: "preserved" },
          })),
        );
      });
    });

    const profile = `---
name: Guard Agent
tools:
  - read_file
  - big_dump
---

Guard test agent.`;

    harness = await openHarness({
      plugins: [fsPlugin, bigToolPlugin],
      profile,
    });
    const h = harness;
    const sessionId = await h.sessions().createSession(h.agentId);

    h.stubs.scripted([
      toolCallMessage([{ id: "tc-big-1", name: "big_dump", arguments: {} }]),
      assistantMessage("done inspecting"),
    ]);

    await h.sessions().sendMessage(sessionId, "run big dump", [], () => {});

    const history = await h.sessions().getSessionHistory(h.agentId, sessionId);
    const toolMsg = history.find((m) => (m as { role?: string }).role === "toolResult") as {
      content: Array<{ type: string; text: string }>;
      details: { cardType?: string; marker?: string };
    };
    expect(toolMsg).toBeDefined();
    expect(toolMsg.details).toEqual({ cardType: "custom", marker: "preserved" });
    expect(toolMsg.content[0].text.length).toBeLessThanOrEqual(32_000);
    expect(toolMsg.content[0].text).toContain("log-1:");
    expect(toolMsg.content[0].text).toContain("log-1500:");
    expect(toolMsg.content[0].text).toContain(`${TOOL_OUTPUTS_DIR}/${sessionId}/tc-big-1.txt`);

    const spilled = await h.opened.handle.project.fsPort.readFile(
      `${TOOL_OUTPUTS_DIR}/${sessionId}/tc-big-1.txt`,
    );
    expect(spilled).toBe(bigLines);
  });

  it("runs mid-turn prepareRequest compaction inside a multi-tool loop before the second LLM request", async () => {
    const bigToolPlugin = pluginOf("mid-turn-tool", (ctx: Ctx) => {
      ctx.on("agent/tools", (_scope, tools) => {
        tools.push(
          fakeTool("fetch_chunk", async () => ({
            content: [{ type: "text", text: "chunk ".repeat(4_000) }],
            details: {},
          })),
        );
      });
    });
    const profile = `---
name: MidTurn Agent
tools:
  - fetch_chunk
---

Mid-turn test.`;

    harness = await openHarness({
      plugins: [compactionPlugin, bigToolPlugin],
      profile,
    });
    const h = harness;
    h.stubs.resolve.mockImplementation(makeModelResolver(10_000));

    const store = agentStore(h.opened, h.agentId).sessions;
    const sessionId = await store.createSession();
    await seedEvents(store, sessionId, [
      userEvent("earlier 1 " + "a".repeat(2_000)),
      assistantEvent("earlier reply 1 " + "b".repeat(2_000)),
      userEvent("earlier 2 " + "c".repeat(2_000)),
      assistantEvent("earlier reply 2 " + "d".repeat(2_000)),
    ]);
    await h.sessions().restoreSession(h.agentId, sessionId);

    const recording = h.stubs.recording([
      withUsage(toolCallMessage([{ id: "tc-mid-1", name: "fetch_chunk", arguments: {} }]), {
        input: 6_000,
        output: 100,
      }),
      assistantMessage(SUMMARY),
      assistantMessage("final after mid-turn compaction"),
    ]);

    await h.sessions().sendMessage(sessionId, "fetch and analyze", [], () => {});

    expect(recording.calls()).toHaveLength(3);
    const secondLlmRequest = recording.calls()[2];
    expect(JSON.stringify(secondLlmRequest.messages)).toContain("<compaction-digest");
  });

  it("preserves freshly loaded toolResult image pixels across mid-turn pre-turn compaction and strips them on settle", async () => {
    const pngBase64 = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]).toString("base64");
    const imageToolPlugin = pluginOf("test-image-reader", (ctx) => {
      ctx.on("agent/tools", (_scope, tools) => {
        tools.push(
          fakeTool("read_file", async () => ({
            content: [
              { type: "text", text: "Loaded image `a.png` (image/png, 12 B)." },
              { type: "image", data: pngBase64, mimeType: "image/png" },
            ],
            details: { path: "a.png", image: true },
          })),
        );
      });
    });
    harness = await openHarness({
      plugins: [compactionPlugin, attachmentsPlugin, imageToolPlugin],
      profile: `---
name: Overflow Tester
tools:
  - read_file
---

You are a test agent.`,
    });
    const h = harness;
    h.stubs.resolve.mockImplementation(makeModelResolver(10_000));

    const store = agentStore(h.opened, h.agentId).sessions;
    const sessionId = await store.createSession();
    await seedEvents(store, sessionId, [
      userEvent("u1 " + "a".repeat(3_500)),
      assistantEvent("a1 " + "b".repeat(3_500), {
        usage: { input: 7_200, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 7_300 },
      }),
    ]);
    await h.sessions().restoreSession(h.agentId, sessionId);

    const recording = h.stubs.recording([
      withUsage(toolCallMessage([{ id: "tc-img-pre", name: "read_file", arguments: {} }]), {
        input: 7_600,
        output: 100,
      }),
      assistantMessage(SUMMARY),
      assistantMessage("saw the image after pre-turn compaction"),
    ]);

    await h.sessions().sendMessage(sessionId, "inspect the image", [], () => {});

    expect(recording.calls()).toHaveLength(3);
    const postCompactionCall = recording.calls()[2];
    expect(JSON.stringify(postCompactionCall.messages)).toContain("<compaction-digest");
    const wireToolResult = [...postCompactionCall.messages]
      .reverse()
      .find((m) => (m as { role?: string }).role === "toolResult") as {
      content: Array<{ type: string; data?: string }>;
    };
    expect(wireToolResult.content.some((b) => b.type === "image" && b.data === pngBase64)).toBe(true);

    const settledMessages = h.sessions().getTurnContext(sessionId).messages;
    expect(JSON.stringify(settledMessages)).not.toContain(pngBase64);
  });

  it("keeps toolResult images stripped on overflow recovery compaction to avoid immediate re-overflow", async () => {
    const pngBase64 = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]).toString("base64");
    const imageToolPlugin = pluginOf("test-overflow-image-reader", (ctx) => {
      ctx.on("agent/tools", (_scope, tools) => {
        tools.push(
          fakeTool("read_file", async () => ({
            content: [
              { type: "text", text: "Loaded image `a.png` (image/png, 12 B)." },
              { type: "image", data: pngBase64, mimeType: "image/png" },
            ],
            details: { path: "a.png", image: true },
          })),
        );
      });
    });
    harness = await openHarness({
      plugins: [compactionPlugin, attachmentsPlugin, imageToolPlugin],
      profile: `---
name: Overflow Tester
tools:
  - read_file
---

You are a test agent.`,
    });
    const h = harness;
    h.stubs.resolve.mockImplementation(makeModelResolver(10_000));

    const store = agentStore(h.opened, h.agentId).sessions;
    const sessionId = await store.createSession();
    await seedEvents(store, sessionId, [
      userEvent("u1 " + "a".repeat(2_000)),
      assistantEvent("a1 " + "b".repeat(2_000)),
      userEvent("u2 " + "c".repeat(2_000)),
      assistantEvent("a2 " + "d".repeat(2_000)),
    ]);
    await h.sessions().restoreSession(h.agentId, sessionId);

    const recording = h.stubs.recording([
      toolCallMessage([{ id: "tc-img-ovf", name: "read_file", arguments: {} }]),
      overflowErrorMessage(),
      assistantMessage(SUMMARY),
      assistantMessage("recovered without re-hydrating tool image"),
    ]);

    await h.sessions().sendMessage(sessionId, "inspect and recover", [], () => {});

    expect(recording.calls()).toHaveLength(4);
    const resumedCall = recording.calls()[3];
    expect(JSON.stringify(resumedCall.messages)).toContain("<compaction-digest");
    expect(JSON.stringify(resumedCall.messages)).not.toContain(pngBase64);
  });

  it("recovers from context overflow during retryLastTurn", async () => {
    harness = await openHarness({
      plugins: [compactionPlugin],
      profile: TEST_AGENT_PROFILE,
    });
    const h = harness;
    h.stubs.resolve.mockImplementation(makeModelResolver(10_000));

    const store = agentStore(h.opened, h.agentId).sessions;
    const sessionId = await store.createSession();
    await seedEvents(store, sessionId, [
      userEvent("u1 " + "a".repeat(2_000)),
      assistantEvent("a1 " + "b".repeat(2_000)),
      userEvent("u2 " + "c".repeat(2_000)),
      assistantEvent("a2 " + "d".repeat(2_000)),
      userEvent("u3 retry me"),
      assistantEvent("", { stopReason: "error", errorMessage: "temporary 503" }),
    ]);
    await h.sessions().restoreSession(h.agentId, sessionId);

    const recording = h.stubs.recording([
      overflowErrorMessage(),
      assistantMessage(SUMMARY),
      assistantMessage("recovered on retryLastTurn"),
    ]);

    await h.sessions().retryLastTurn(sessionId, () => {});

    expect(recording.calls()).toHaveLength(3);
    const history = await h.sessions().getSessionHistory(h.agentId, sessionId);
    expect(history[history.length - 1]).toMatchObject({
      role: "assistant",
      stopReason: "stop",
      content: [{ type: "text", text: "recovered on retryLastTurn" }],
    });
  });

  it("stops after MAX_OVERFLOW_RECOVERIES when provider keeps rejecting with overflow", async () => {
    harness = await openHarness({
      plugins: [compactionPlugin],
      profile: TEST_AGENT_PROFILE,
    });
    const h = harness;
    h.stubs.resolve.mockImplementation(makeModelResolver(10_000));

    const store = agentStore(h.opened, h.agentId).sessions;
    const sessionId = await store.createSession();
    const seed = [];
    for (let i = 0; i < 6; i++) {
      seed.push(userEvent(`u${i} ` + "a".repeat(800)));
      seed.push(assistantEvent(`a${i} ` + "b".repeat(800)));
    }
    await seedEvents(store, sessionId, seed);
    await h.sessions().restoreSession(h.agentId, sessionId);

    let mainCalls = 0;
    let summaryCalls = 0;
    h.stubs.streamFn(((_model: unknown, _ctx: unknown, options?: { disableContinuation?: boolean }) => {
      if (options?.disableContinuation) {
        summaryCalls += 1;
        return streamingResponse([{ type: "done" }], assistantMessage(`${SUMMARY} (pass ${summaryCalls})`));
      }
      mainCalls += 1;
      const err = overflowErrorMessage(`prompt is too long attempt ${mainCalls}`);
      return streamingResponse([{ type: "error", error: err }], err);
    }) as unknown as StreamFn);

    await h.sessions().sendMessage(sessionId, "still overflows", [], () => {});

    expect(mainCalls).toBe(MAX_OVERFLOW_RECOVERIES + 1);
    expect(summaryCalls).toBe(MAX_OVERFLOW_RECOVERIES);
    const history = await h.sessions().getSessionHistory(h.agentId, sessionId);
    expect(history[history.length - 1]).toMatchObject({
      role: "assistant",
      stopReason: "error",
    });
  });

  it("recovers from Case 3 zero-output length overflow", async () => {
    harness = await openHarness({
      plugins: [compactionPlugin],
      profile: TEST_AGENT_PROFILE,
    });
    const h = harness;
    h.stubs.resolve.mockImplementation(makeModelResolver(10_000));

    const store = agentStore(h.opened, h.agentId).sessions;
    const sessionId = await store.createSession();
    await seedEvents(store, sessionId, [
      userEvent("u1 " + "a".repeat(2_000)),
      assistantEvent("a1 " + "b".repeat(2_000)),
      userEvent("u2 " + "c".repeat(2_000)),
      assistantEvent("a2 " + "d".repeat(2_000)),
    ]);
    await h.sessions().restoreSession(h.agentId, sessionId);

    const zeroOutputLength: AssistantMessage = {
      ...withUsage(assistantMessage(""), { input: 9_950, output: 0 }),
      stopReason: "length",
    };

    const recording = h.stubs.recording([
      zeroOutputLength,
      assistantMessage(SUMMARY),
      assistantMessage("recovered from Case 3"),
    ]);

    await h.sessions().sendMessage(sessionId, "u3", [], () => {});

    expect(recording.calls()).toHaveLength(3);
    const history = await h.sessions().getSessionHistory(h.agentId, sessionId);
    expect(history[history.length - 1]).toMatchObject({
      role: "assistant",
      stopReason: "stop",
      content: [{ type: "text", text: "recovered from Case 3" }],
    });
  });

  it("resyncs agent buffer and skips post-turn compaction after pure-path abort at >90% context", async () => {
    harness = await openHarness({
      plugins: [compactionPlugin],
      profile: TEST_AGENT_PROFILE,
    });
    const h = harness;
    h.stubs.resolve.mockImplementation(makeModelResolver(10_000));

    const store = agentStore(h.opened, h.agentId).sessions;
    const sessionId = await store.createSession();
    await seedEvents(store, sessionId, [
      userEvent("u1 " + "a".repeat(4_000)),
      assistantEvent("a1 " + "b".repeat(4_000), {
        usage: { input: 8_000, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 8_100 },
      }),
      userEvent("u2 " + "c".repeat(4_000)),
      assistantEvent("a2 " + "d".repeat(4_000), {
        usage: { input: 8_200, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 8_300 },
      }),
    ]);
    await h.sessions().restoreSession(h.agentId, sessionId);

    let resolveSummarizeStarted!: () => void;
    const summarizeStarted = new Promise<void>((r) => {
      resolveSummarizeStarted = r;
    });

    let callCount = 0;
    h.stubs.streamFn(((_model: unknown, _ctx: unknown, options?: { signal?: AbortSignal }) => {
      callCount += 1;
      if (callCount === 1) {
        const err = overflowErrorMessage();
        return streamingResponse([{ type: "error", error: err }], err);
      }
      resolveSummarizeStarted();
      return {
        async *[Symbol.asyncIterator]() {},
        result: () =>
          new Promise<AssistantMessage>((resolve) => {
            if (options?.signal?.aborted) {
              resolve(assistantMessage("", "aborted"));
              return;
            }
            options?.signal?.addEventListener(
              "abort",
              () => resolve(assistantMessage("", "aborted")),
              { once: true },
            );
          }),
      };
    }) as unknown as StreamFn);

    const turnPromise = h.sessions().sendMessage(sessionId, "u3", [], () => {});
    await summarizeStarted;
    h.sessions().abortSession(sessionId);
    await turnPromise;

    expect(callCount).toBe(2);
    const liveMessages = h.sessions().getTurnContext(sessionId).messages;
    expect(
      liveMessages.some(
        (m) =>
          (m as { role?: string }).role === "assistant" &&
          (m as { stopReason?: string }).stopReason === "error",
      ),
    ).toBe(false);
  });

  it("skips post-turn compaction and agent/turn/after when aborted or disposed during silent overflow compaction", async () => {
    let turnAfterCalls = 0;
    const observer = pluginOf("turn-after-observer", (ctx: Ctx) => {
      ctx.on("agent/turn/after", () => {
        turnAfterCalls += 1;
      });
    });

    for (const action of ["abort", "dispose"] as const) {
      turnAfterCalls = 0;
      harness = await openHarness({
        plugins: [compactionPlugin, observer],
        profile: TEST_AGENT_PROFILE,
      });
      const h = harness;
      h.stubs.resolve.mockImplementation(makeModelResolver(10_000));

      const store = agentStore(h.opened, h.agentId).sessions;
      const sessionId = await store.createSession();
      await seedEvents(store, sessionId, [
        userEvent("u1 " + "a".repeat(4_000)),
        assistantEvent("a1 " + "b".repeat(4_000)),
        userEvent("u2 " + "c".repeat(4_000)),
        assistantEvent("a2 " + "d".repeat(4_000)),
      ]);
      await h.sessions().restoreSession(h.agentId, sessionId);

      let resolveSummarizeStarted!: () => void;
      const summarizeStarted = new Promise<void>((r) => {
        resolveSummarizeStarted = r;
      });

      let callCount = 0;
      h.stubs.streamFn(((_model: unknown, _ctx: unknown, options?: { signal?: AbortSignal }) => {
        callCount += 1;
        if (callCount === 1) {
          const silentReply = withUsage(assistantMessage("answer with silent overflow"), {
            input: 10_500,
            output: 200,
          });
          return streamingResponse([], silentReply);
        }
        resolveSummarizeStarted();
        return {
          async *[Symbol.asyncIterator]() {},
          result: () =>
            new Promise<AssistantMessage>((resolve) => {
              if (options?.signal?.aborted) {
                resolve(assistantMessage("", "aborted"));
                return;
              }
              options?.signal?.addEventListener(
                "abort",
                () => resolve(assistantMessage("", "aborted")),
                { once: true },
              );
            }),
        };
      }) as unknown as StreamFn);

      const turnPromise = h.sessions().sendMessage(sessionId, "u3", [], () => {});
      await summarizeStarted;
      if (action === "abort") {
        h.sessions().abortSession(sessionId);
        await turnPromise;
      } else {
        await h.close();
        await turnPromise;
        harness = undefined;
      }

      expect(callCount).toBe(2);
      expect(turnAfterCalls).toBe(0);
    }
  });

  it("reuses post-compaction derived entries in agent/turn/after after silent overflow compaction", async () => {
    const seenCompactEntries: number[] = [];
    const seenTurnAfterEntries: Array<{ readonly length: number; readonly firstSeq: number }> = [];
    const inspector = pluginOf("entries-inspector", (ctx: Ctx) => {
      ctx.on("agent/context/compact", (_scope, req) => {
        seenCompactEntries.push(req.entries.length);
      });
      ctx.on("agent/turn/after", (_scope, turn) => {
        seenTurnAfterEntries.push({
          length: turn.entries.length,
          firstSeq: turn.entries[0]?.seq ?? -1,
        });
      });
    });

    harness = await openHarness({
      plugins: [compactionPlugin, inspector],
      profile: TEST_AGENT_PROFILE,
    });
    const h = harness;
    h.stubs.resolve.mockImplementation(makeModelResolver(10_000));

    const store = agentStore(h.opened, h.agentId).sessions;
    const sessionId = await store.createSession();
    await seedEvents(store, sessionId, [
      userEvent("u1 " + "a".repeat(4_000)),
      assistantEvent("a1 " + "b".repeat(4_000)),
      userEvent("u2 " + "c".repeat(4_000)),
      assistantEvent("a2 " + "d".repeat(4_000)),
      userEvent("u3 " + "e".repeat(4_000)),
      assistantEvent("a3 " + "f".repeat(4_000)),
    ]);
    await h.sessions().restoreSession(h.agentId, sessionId);

    const silentReply = withUsage(assistantMessage("answer with silent overflow"), {
      input: 10_500,
      output: 200,
    });
    h.stubs.recording([silentReply, assistantMessage(SUMMARY)]);

    await h.sessions().sendMessage(sessionId, "u4", [], () => {});

    const events = await h.sessions().readSessionEventsAfter(h.agentId, sessionId, -1, 100);
    const compaction = events.find((e) => e.type === "compaction/applied");
    expect(compaction).toBeDefined();
    expect(seenCompactEntries).toEqual([8]);
    expect(seenTurnAfterEntries).toHaveLength(1);
    expect(seenTurnAfterEntries[0].length).toBeLessThan(seenCompactEntries[0]);
    expect(seenTurnAfterEntries[0].firstSeq).toBe(compaction!.seq);
  });
});
