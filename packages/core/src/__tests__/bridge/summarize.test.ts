import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Agent } from "@earendil-works/pi-agent-core";
import type { AgentMessage, AgentTool, StreamFn } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { createSummarizer } from "../../bridge/summarize.js";

const SUMMARY = "Earlier: the user asked for a summary.";

const message = (role: "user" | "assistant", text: string, stopReason: "stop" | "error" | "aborted" | "length" = "stop") =>
  ({
    role,
    content: [{ type: "text", text }],
    api: "openai-completions",
    provider: "openai",
    model: "stub",
    stopReason,
    timestamp: 1,
  }) as unknown as AssistantMessage;

const tool = (name: string): AgentTool =>
  ({
    name,
    label: name,
    description: `${name} tool`,
    parameters: { type: "object", properties: { path: { type: "string" } } },
    execute: vi.fn(),
  }) as unknown as AgentTool;

function makeAgent(options: { tools?: AgentTool[]; project?: boolean } = {}) {
  return new Agent({
    initialState: {
      systemPrompt: "SYSTEM PROMPT",
      model: { id: "m-1", provider: "p" } as never,
      tools: options.tools ?? [],
    },
    streamFn: vi.fn() as unknown as StreamFn,
    ...(options.project
      ? {
          convertToLlm: (messages: AgentMessage[]) =>
            messages.filter((m) => (m as { role: string }).role !== "notification"),
        }
      : {}),
  });
}

function harness(options: { agent?: Agent; stream?: StreamFn; model?: boolean } = {}) {
  const log = { warn: vi.fn() };
  const stream =
    options.stream ??
    (vi.fn(() => ({
      async *[Symbol.asyncIterator]() {},
      result: async () => message("assistant", SUMMARY),
    })) as unknown as StreamFn);
  const agent = options.agent ?? makeAgent();
  const summarize = createSummarizer({
    agent,
    model: options.model === false ? () => undefined : () => agent.state.model,
    baseStreamFn: () => stream,
    sessionId: "session-1",
    log: log as never,
  });
  return { summarize, stream, agent, log };
}

const messages = [
  { role: "user", content: "first question", timestamp: 1 },
  { role: "assistant", content: [{ type: "text", text: "first answer" }], timestamp: 2 },
] as unknown as AgentMessage[];

describe("createSummarizer — request construction", () => {
  it("sends the current system prompt, tool declarations, converted messages and the trailing instruction in one request", async () => {
    const read_file = tool("read_file");
    const { summarize, stream } = harness({ agent: makeAgent({ tools: [read_file], project: true }) });

    const outcome = await summarize({
      messages: [
        ...messages,
        { role: "notification", content: "ui-only", timestamp: 3 },
      ] as AgentMessage[],
      maxTokens: 4321,
      instruction: "Summarize this conversation",
    });

    expect(outcome).toEqual({ text: SUMMARY });
    expect(stream).toHaveBeenCalledTimes(1);
    const [model, context, options] = (stream as unknown as { mock: { calls: unknown[][] } }).mock.calls[0];
    expect(model).toMatchObject({ id: "m-1", provider: "p" });
    expect(options).toMatchObject({ sessionId: "session-1", disableContinuation: true, maxTokens: 4321 });
    expect((options as { signal: AbortSignal }).signal).toBeInstanceOf(AbortSignal);
    const wire = (context as { messages: Array<Record<string, unknown>> }).messages;
    expect(wire.map((entry) => entry.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(wire[0]).toMatchObject({ role: "system", content: "SYSTEM PROMPT" });
    expect((wire[0].toolsAdded as Array<Record<string, unknown>>).map((entry) => entry.name)).toEqual(["read_file"]);
    expect((wire[0].toolsAdded as Array<Record<string, unknown>>)[0]).not.toHaveProperty("execute");
    expect(wire[3]).toMatchObject({ role: "user", content: "Summarize this conversation" });
    expect(wire.slice(1, 3)).toEqual(messages);
  });

  it("calls whatever base stream function is current at call time", async () => {
    const first = vi.fn(() => ({ async *[Symbol.asyncIterator]() {}, result: async () => message("assistant", "one") })) as unknown as StreamFn;
    const second = vi.fn(() => ({ async *[Symbol.asyncIterator]() {}, result: async () => message("assistant", "two") })) as unknown as StreamFn;
    let current = first;
    const agent = makeAgent();
    const summarize = createSummarizer({
      agent,
      model: () => agent.state.model,
      baseStreamFn: () => current,
      sessionId: "s",
      log: { warn: vi.fn() } as never,
    });

    expect(await summarize({ messages, maxTokens: 10, instruction: "x" })).toEqual({ text: "one" });
    current = second;
    expect(await summarize({ messages, maxTokens: 10, instruction: "x" })).toEqual({ text: "two" });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe("createSummarizer — null cases", () => {
  it("returns null without a request when there is no model or no base stream function", async () => {
    const stream = vi.fn();
    const noModel = harness({ stream, model: false });
    const noStream = createSummarizer({
      agent: makeAgent(),
      model: () => ({ id: "m" } as never),
      baseStreamFn: () => undefined,
      sessionId: "s",
      log: { warn: vi.fn() } as never,
    });

    expect(await noModel.summarize({ messages, maxTokens: 10, instruction: "x" })).toBeNull();
    expect(await noStream({ messages, maxTokens: 10, instruction: "x" })).toBeNull();
    expect(stream).not.toHaveBeenCalled();
  });

  it("returns null without a request when the caller's signal is already aborted", async () => {
    const { summarize, stream } = harness();
    const controller = new AbortController();
    controller.abort();

    expect(await summarize({ messages, maxTokens: 10, instruction: "x", signal: controller.signal })).toBeNull();
    expect(stream).not.toHaveBeenCalled();
  });

  it.each(["error", "aborted"] as const)("returns null when the summary stops with %s", async (stopReason) => {
    const stream = vi.fn(() => ({
      async *[Symbol.asyncIterator]() {},
      result: async () => message("assistant", "partial", stopReason),
    })) as unknown as StreamFn;
    const { summarize, log } = harness({ stream });

    expect(await summarize({ messages, maxTokens: 10, instruction: "x" })).toBeNull();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("returns null and warns when the stream function throws or its result rejects", async () => {
    const throwing = vi.fn(() => {
      throw new Error("stream exploded");
    }) as unknown as StreamFn;
    const rejecting = vi.fn(() => ({
      async *[Symbol.asyncIterator]() {},
      result: async () => {
        throw new Error("result exploded");
      },
    })) as unknown as StreamFn;

    expect(await harness({ stream: throwing }).summarize({ messages, maxTokens: 10, instruction: "x" })).toBeNull();
    const { summarize, log } = harness({ stream: rejecting });
    expect(await summarize({ messages, maxTokens: 10, instruction: "x" })).toBeNull();

    expect(vi.mocked(throwing).mock.calls[0]).toHaveLength(3);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect((log.warn.mock.calls[0][0] as Error).message).toBe("result exploded");
    expect(log.warn.mock.calls[0][1]).toContain("summary request failed");
  });

  it("joins text blocks and trims the summary; a length stop still returns the text with a warn", async () => {
    const stream = vi.fn(() => ({
      async *[Symbol.asyncIterator]() {},
      result: async () =>
        ({
          ...message("assistant", "", "length"),
          content: [
            { type: "thinking", thinking: "hidden" },
            { type: "text", text: "  part one " },
            { type: "text", text: "part two\n" },
          ],
        }) as unknown as AssistantMessage,
    })) as unknown as StreamFn;
    const { summarize, log } = harness({ stream });

    expect(await summarize({ messages, maxTokens: 77, instruction: "x" })).toEqual({ text: "part one part two" });
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(String(log.warn.mock.calls[0][0])).toContain("hit the token budget");
    expect(log.warn.mock.calls[0][2]).toBe(77);
  });
});

describe("createSummarizer — abort signals", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const abortable = vi.fn((_model: unknown, _context: unknown, options?: { signal?: AbortSignal }) => ({
    async *[Symbol.asyncIterator]() {},
    result: () =>
      new Promise<AssistantMessage>((resolve) => {
        const aborted = message("assistant", "", "aborted");
        if (options?.signal?.aborted) {
          resolve(aborted);
          return;
        }
        options?.signal?.addEventListener("abort", () => resolve(aborted), { once: true });
      }),
  })) as unknown as StreamFn;

  it("aborts the request after the 60s timeout and returns null", async () => {
    const { summarize } = harness({ stream: abortable });

    const pending = summarize({ messages, maxTokens: 10, instruction: "x" });
    await vi.advanceTimersByTimeAsync(59_999);
    expect(vi.mocked(abortable).mock.calls[0][2]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(await pending).toBeNull();
    expect(vi.mocked(abortable).mock.calls[0][2]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts the request when the caller's signal aborts and detaches afterwards", async () => {
    const { summarize } = harness({ stream: abortable });
    const controller = new AbortController();

    const pending = summarize({ messages, maxTokens: 10, instruction: "x", signal: controller.signal });
    controller.abort();
    controller.abort();

    expect(await pending).toBeNull();
    expect(vi.mocked(abortable).mock.calls[0][2]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the timeout once the request settled so no timer lingers", async () => {
    const completing = vi.fn(() => ({
      async *[Symbol.asyncIterator]() {},
      result: async () => message("assistant", SUMMARY),
    })) as unknown as StreamFn;
    const { summarize } = harness({ stream: completing });

    expect(await summarize({ messages, maxTokens: 10, instruction: "x" })).toEqual({ text: SUMMARY });
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(vi.mocked(completing).mock.calls[0][2]?.signal?.aborted).toBe(false);
  });
});
