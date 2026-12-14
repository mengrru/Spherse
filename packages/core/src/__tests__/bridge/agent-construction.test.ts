import { describe, expect, it, vi } from "vitest";
import { Agent } from "@earendil-works/pi-agent-core";
import type { AgentMessage, AgentTool, StreamFn } from "@earendil-works/pi-agent-core";
import { registerSessionResourceCleanup } from "@earendil-works/pi-ai/session-resources";
import { constructAgent, releaseSessionResources, wireToolHooks, type ToolHooks } from "../../bridge/agent-construction.js";
import type { ModelsService } from "../../services/models/models-service.js";
import type { AgentProfile } from "../../types.js";
import { createSilentLogger, type Logger } from "../../logger.js";

const profile: AgentProfile = {
  id: "agent-1",
  name: "Prompt Agent",
  slug: "prompt-agent",
  systemPrompt: "You are a prompt probe.",
  tools: ["read_file"],
  filePath: ".spherse/agents/prompt-agent/profile.md",
};

const modelsOf = () => {
  const getChatStreamFn = vi.fn(() => vi.fn());
  const resolveModelById = vi.fn((modelId: string) => ({ id: modelId, provider: "p", contextWindow: 1000 }));
  return { models: { getChatStreamFn, resolveModelById } as unknown as ModelsService, getChatStreamFn };
};

describe("constructAgent", () => {
  const streamFn = vi.fn() as unknown as StreamFn;

  it("constructs an Agent whose initial state carries the prompt, tools, model and thinking level", async () => {
    const stubs = modelsOf();
    const read_file = {
      name: "read_file",
      label: "read",
      parameters: { type: "object", properties: {} },
    } as unknown as AgentTool;

    const agent = await constructAgent({
      profile,
      sessionId: "s-4",
      systemPrompt: "<agent-profile>\nYou are a prompt probe.\n</agent-profile>",
      tools: [read_file],
      contextProjectors: [],
      streamFn,
      models: stubs.models,
      runConfig: { current: () => ({ defaultModel: "m-1", thinkingLevel: "low", sampling: { temperature: 0.2 } }) },
      logger: createSilentLogger(),
    });

    expect(stubs.getChatStreamFn).not.toHaveBeenCalled();
    expect(agent.streamFunction).toBe(streamFn);
    expect(agent.sessionId).toBe("s-4");
    expect(agent.identity).toEqual({ attribution: null });
    expect(agent.state.systemPrompt).toContain("You are a prompt probe.");
    expect(agent.state.model.id).toBe("m-1");
    expect(agent.state.thinkingLevel).toBe("low");
    expect(agent.state.tools).toEqual([read_file]);
    expect(agent.transformContext).toBeUndefined();
    expect(agent.beforeToolCall).toBeUndefined();
    expect(agent.afterToolCall).toBeUndefined();
  });

  it("leaves the model unset for the caller to configure when none resolves and warns once", async () => {
    const warn = vi.fn();
    const resolveModelById = vi.fn(() => {
      throw new Error("unknown model");
    });

    const agent = await constructAgent({
      profile,
      sessionId: "s-5",
      systemPrompt: "",
      tools: [],
      contextProjectors: [],
      streamFn,
      models: { getChatStreamFn: vi.fn(), resolveModelById } as never,
      runConfig: { current: () => ({ defaultModel: "p/missing", thinkingLevel: "high" }) },
      logger: { warn } as never,
    });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(agent.state.thinkingLevel).toBe("high");
    expect(agent.state.model.id).toBe("unknown");
  });

  it("prefers the profile model and thinking level over the run config", async () => {
    const stubs = modelsOf();

    const agent = await constructAgent({
      profile: { ...profile, model: "p/agent-own", thinkingLevel: "off" },
      sessionId: "s-6",
      systemPrompt: "",
      tools: [],
      contextProjectors: [],
      streamFn,
      models: stubs.models,
      runConfig: { current: () => ({ defaultModel: "p/global", thinkingLevel: "high" }) },
      logger: createSilentLogger(),
    });

    expect(agent.state.model.id).toBe("p/agent-own");
    expect(agent.state.thinkingLevel).toBe("off");
  });

  it("convertToLlm applies context projectors in order and then keeps only LLM roles", async () => {
    const seen: string[] = [];
    const agent = await constructAgent({
      profile,
      sessionId: "s-7",
      systemPrompt: "",
      tools: [],
      contextProjectors: [
        (messages) => {
          seen.push(`first:${messages.length}`);
          return [...messages, { role: "user", content: "injected", timestamp: 0 }];
        },
        (messages) => {
          seen.push(`second:${messages.length}`);
          return messages.map((m) => (m.role === "user" ? { ...m, content: "projected" } : m));
        },
      ],
      streamFn,
      models: modelsOf().models,
      runConfig: { current: () => ({}) },
      logger: createSilentLogger(),
    });

    const out = await agent.convertToLlm([
      { role: "system", content: "p", timestamp: 0 },
      { role: "user", content: "q", timestamp: 1 },
      { role: "toolResult", toolCallId: "t", toolName: "n", content: [], timestamp: 2 },
      { role: "notification", content: "ui-only", timestamp: 3 },
    ] as AgentMessage[]);

    expect(seen).toEqual(["first:4", "second:5"]);
    expect(out).toEqual([
      { role: "system", content: "p", timestamp: 0 },
      { role: "user", content: "projected", timestamp: 1 },
      { role: "toolResult", toolCallId: "t", toolName: "n", content: [], timestamp: 2 },
      { role: "user", content: "projected", timestamp: 0 },
    ]);
  });

  it("does not resolve a model when neither the profile nor the run config names one", async () => {
    const resolveModelById = vi.fn();

    await constructAgent({
      profile,
      sessionId: "s-8",
      systemPrompt: "",
      tools: [],
      contextProjectors: [],
      streamFn,
      models: { getChatStreamFn: vi.fn(), resolveModelById } as never,
      runConfig: { current: () => ({}) },
      logger: createSilentLogger(),
    });

    expect(resolveModelById).not.toHaveBeenCalled();
  });
});

describe("wireToolHooks", () => {
  const makeAgent = () =>
    new Agent({
      initialState: { systemPrompt: "", model: { id: "m", provider: "p" } as never },
      streamFn: vi.fn() as unknown as StreamFn,
    });

  const beforeContext = (args: unknown) =>
    ({
      assistantMessage: { role: "assistant", content: [] },
      toolCall: { type: "toolCall", id: "tc-1", name: "read_file", arguments: args },
      args,
      context: { messages: [] },
    }) as never;

  const afterContext = (result: unknown, isError: boolean) =>
    ({
      assistantMessage: { role: "assistant", content: [] },
      toolCall: { type: "toolCall", id: "tc-1", name: "read_file", arguments: { path: "a" } },
      args: { path: "a" },
      result,
      isError,
      context: { messages: [] },
    }) as never;

  it("maps a veto from the hook to pi's block result and passes a narrow call view", async () => {
    const agent = makeAgent();
    const hooks: ToolHooks = {
      beforeToolCall: vi.fn(async () => ({ block: true as const, reason: "not allowed" })),
      afterToolCall: vi.fn(),
    };
    wireToolHooks(agent, hooks, createSilentLogger());

    const result = await agent.beforeToolCall!(beforeContext({ path: "secret" }));

    expect(result).toEqual({ block: true, reason: "not allowed" });
    expect(hooks.beforeToolCall).toHaveBeenCalledWith({
      toolCallId: "tc-1",
      toolName: "read_file",
      args: { path: "secret" },
    });
  });

  it("returns undefined so pi proceeds when the hook raises no veto", async () => {
    const agent = makeAgent();
    wireToolHooks(
      agent,
      { beforeToolCall: async () => undefined, afterToolCall: () => void 0 },
      createSilentLogger(),
    );

    expect(await agent.beforeToolCall!(beforeContext({}))).toBeUndefined();
  });

  it("lets a rejecting before-hook propagate so pi fails the call", async () => {
    const agent = makeAgent();
    wireToolHooks(
      agent,
      {
        beforeToolCall: async () => {
          throw new Error("policy check failed");
        },
        afterToolCall: () => void 0,
      },
      createSilentLogger(),
    );

    await expect(agent.beforeToolCall!(beforeContext({}))).rejects.toThrow("policy check failed");
  });

  it("observes the executed result and never overrides it", async () => {
    const agent = makeAgent();
    const result = { content: [{ type: "text" as const, text: "ok" }], details: { ok: true } };
    const hooks: ToolHooks = { beforeToolCall: async () => undefined, afterToolCall: vi.fn() };
    wireToolHooks(agent, hooks, createSilentLogger());

    const override = await agent.afterToolCall!(afterContext(result, false));

    expect(override).toBeUndefined();
    expect(hooks.afterToolCall).toHaveBeenCalledWith({
      toolCallId: "tc-1",
      toolName: "read_file",
      args: { path: "a" },
      result,
      isError: false,
    });
  });

  it("keeps the tool result when the observer throws and reports the failure", async () => {
    const agent = makeAgent();
    const logger: Logger = { ...createSilentLogger(), error: vi.fn() };
    wireToolHooks(
      agent,
      {
        beforeToolCall: async () => undefined,
        afterToolCall: () => {
          throw new Error("observer boom");
        },
      },
      logger,
    );

    expect(await agent.afterToolCall!(afterContext({ content: [], details: {} }, true))).toBeUndefined();
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});

describe("releaseSessionResources", () => {
  it("invokes registered pi-ai session cleanup callbacks for the sessionId", () => {
    const seen: (string | undefined)[] = [];
    const unregister = registerSessionResourceCleanup((sessionId) => {
      seen.push(sessionId);
    });
    try {
      releaseSessionResources("s-cleanup");
      expect(seen).toEqual(["s-cleanup"]);
    } finally {
      unregister();
    }
  });

  it("swallows cleanup errors and logs a warning", () => {
    const warn = vi.fn();
    const unregister = registerSessionResourceCleanup(() => {
      throw new Error("cleanup boom");
    });
    try {
      expect(() => releaseSessionResources("s-fail", { warn })).not.toThrow();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      unregister();
    }
  });
});
