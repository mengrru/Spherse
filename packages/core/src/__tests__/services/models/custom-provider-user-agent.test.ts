import { describe, it, expect, afterEach, beforeAll } from "vitest";
import type { ModelsService } from "../../../services/models/models-service.js";
import { constructAgent } from "../../../bridge/agent-construction.js";
import { createSilentLogger } from "../../../logger.js";
import type { AgentProfile } from "../../../types.js";
import { createModels } from "./helpers.js";

let catalog: ModelsService;

beforeAll(async () => {
  catalog = await createModels();
});
import type { Api, Context, Model } from "@earendil-works/pi-ai";

const chatContext: Context = {
  messages: [{ role: "user", content: "hi", timestamp: Date.now() }],
};

function sseBody(): string {
  const chunk = (delta: Record<string, unknown>, finishReason: string | null) =>
    JSON.stringify({
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: 1,
      model: "test-model",
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    });
  return [
    `data: ${chunk({ role: "assistant", content: "hi" }, null)}`,
    "",
    `data: ${chunk({}, "stop")}`,
    "",
    "data: [DONE]",
    "",
    "",
  ].join("\n");
}

async function captureRequestHeaders(
  model: Model<Api>,
  options: Record<string, unknown> = {},
  body: string = sseBody(),
): Promise<Headers[]> {
  const requestHeaders: Headers[] = [];
  const fetch = async (_input: unknown, init?: RequestInit) => {
    requestHeaders.push(new Headers(init?.headers));
    return new Response(body, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  };
  const stream = catalog.getChatModels().streamSimple(model, chatContext, {
    fetch: fetch as typeof globalThis.fetch,
    ...options,
  });
  for await (const _event of stream) void _event;
  return requestHeaders;
}

function registerCustomProvider() {
  catalog.syncCustomProviders(
    [{ id: "custom-ua", name: "UA Test", baseUrl: "https://ua.example.com/v1", models: ["model-a"], keyless: false }],
    { "custom-ua": "sk-test" },
  );
  return catalog.resolveModelById("custom-ua/model-a");
}

afterEach(() => {
  catalog.syncCustomProviders([], {});
});

describe("custom provider user-agent", () => {
  it("does not send a user-agent header for custom provider requests", async () => {
    const model = registerCustomProvider();

    const requestHeaders = await captureRequestHeaders(model);

    expect(requestHeaders).toHaveLength(1);
    expect(requestHeaders[0].has("user-agent")).toBe(false);
  });

  it("sends pi's runtime user-agent for builtin providers (pi-ai >=0.84.3)", async () => {
    // pi-ai 0.84.3 起 OpenAI 兼容适配器默认发送 pi 的运行时 UA，
    // 不再落到 OpenAI SDK 默认的 OpenAI/JS（见 pi release v0.84.3
    // "Changed inherited Anthropic, Azure OpenAI, Google, Mistral, and
    // OpenAI adapters to send Pi's default User-Agent unless overridden"）。
    const builtinModels = catalog.getChatModels()
      .getModels("deepseek")
      .filter((m) => m.api === "openai-completions");
    expect(builtinModels.length).toBeGreaterThan(0);

    const requestHeaders = await captureRequestHeaders(builtinModels[0], { apiKey: "sk-test" });

    expect(requestHeaders).toHaveLength(1);
    expect(requestHeaders[0].get("user-agent")).toMatch(/^pi\/[\d.]+(?:-[\w.]+)? \(/);
  });

  it("prefers an explicitly provided user-agent over suppression", async () => {
    const model = registerCustomProvider();

    const requestHeaders = await captureRequestHeaders(model, {
      apiKey: "sk-test",
      headers: { "User-Agent": "Spherse/1.0" },
    });

    expect(requestHeaders).toHaveLength(1);
    expect(requestHeaders[0].get("user-agent")).toBe("Spherse/1.0");
  });

  it("prefers an explicitly provided lowercase user-agent key over suppression", async () => {
    const model = registerCustomProvider();

    const requestHeaders = await captureRequestHeaders(model, {
      apiKey: "sk-test",
      headers: { "user-agent": "Spherse-Lower/1.0" },
    });

    expect(requestHeaders).toHaveLength(1);
    expect(requestHeaders[0].get("user-agent")).toBe("Spherse-Lower/1.0");
  });

  it("does not send a user-agent header for keyless custom providers", async () => {
    catalog.syncCustomProviders(
      [{ id: "custom-keyless-ua", name: "Keyless UA", baseUrl: "https://keyless.example.com/v1", models: ["m"], keyless: true }],
      {},
    );
    const model = catalog.resolveModelById("custom-keyless-ua/m");

    const requestHeaders = await captureRequestHeaders(model);

    expect(requestHeaders).toHaveLength(1);
    expect(requestHeaders[0].has("user-agent")).toBe(false);
  });

  it("sends pi's runtime user-agent for kimi-coding (pi-ai >=1.3.0)", async () => {
    // pi-ai 1.3.0 起 kimi-coding 改用 OpenAI Chat Completions（api.kimi.com/coding/v1），
    // UA 沿用 pi 运行时默认（0.84.2 起不再在模型上定义 KimiCLI/1.5 UA）。
    const kimiModels = catalog.getChatModels()
      .getModels("kimi-coding")
      .filter((m) => m.api === "openai-completions");
    expect(kimiModels.length).toBeGreaterThan(0);

    const requestHeaders = await captureRequestHeaders(
      kimiModels[0],
      { apiKey: "sk-test" },
    );

    expect(requestHeaders).toHaveLength(1);
    expect(requestHeaders[0].get("user-agent")).toMatch(/^pi\/[\d.]+(?:-[\w.]+)? \(/);
  });

  it("suppresses pi attribution headers on openrouter and opencode-go when driven through constructAgent", async () => {
    const captureViaAgent = async (modelId: string, apiKey: string) => {
      const requestHeaders: Headers[] = [];
      const mockFetch = async (_input: unknown, init?: RequestInit) => {
        requestHeaders.push(new Headers(init?.headers));
        return new Response(sseBody(), {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      };
      const baseStreamFn = catalog.getChatStreamFn();
      const profile: AgentProfile = {
        id: "agent-id-test",
        name: "Identity Probe",
        slug: "identity-probe",
        systemPrompt: "probe",
        tools: [],
        model: modelId,
        filePath: ".spherse/agents/identity-probe/profile.md",
      };
      const agent = await constructAgent({
        profile,
        sessionId: "s-identity",
        systemPrompt: "probe",
        tools: [],
        contextProjectors: [],
        streamFn: (model, context, options) =>
          baseStreamFn(model, context, { ...options, apiKey, fetch: mockFetch as typeof globalThis.fetch }),
        models: catalog,
        runConfig: { current: () => ({}) },
        logger: createSilentLogger(),
      });
      await agent.prompt({ role: "user", content: "hi", timestamp: Date.now() });
      return requestHeaders;
    };

    const openrouterModel = catalog
      .getChatModels()
      .getModels("openrouter")
      .find((m) => m.api === "openai-completions");
    expect(openrouterModel).toBeDefined();
    const orHeaders = await captureViaAgent(`openrouter/${openrouterModel!.id}`, "sk-or-test");
    expect(orHeaders).toHaveLength(1);
    expect(orHeaders[0].has("http-referer")).toBe(false);
    expect(orHeaders[0].has("x-openrouter-title")).toBe(false);
    expect(orHeaders[0].has("x-openrouter-categories")).toBe(false);

    const opencodeModel = catalog
      .getChatModels()
      .getModels("opencode-go")
      .find((m) => m.api === "openai-completions");
    expect(opencodeModel).toBeDefined();
    const ocHeaders = await captureViaAgent(`opencode-go/${opencodeModel!.id}`, "sk-oc-test");
    expect(ocHeaders).toHaveLength(1);
    expect(ocHeaders[0].has("x-opencode-client")).toBe(false);

    registerCustomProvider();
    const customHeaders = await captureViaAgent("custom-ua/model-a", "sk-test");
    expect(customHeaders).toHaveLength(1);
    expect(customHeaders[0].has("user-agent")).toBe(false);
  });
});
