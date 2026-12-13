import { describe, expect, it, vi } from "vitest";
import {
  ModelCatalog,
  SPHERSE_CLOUD_DEFAULT_MODEL,
  SPHERSE_CLOUD_DEFAULT_MODEL_ID,
  SPHERSE_CLOUD_PROVIDER_ID,
} from "../services/models/catalog.js";

describe("Spherse cloud provider in ModelCatalog", () => {
  it("is absent until configured and appears first when registered", () => {
    const catalog = new ModelCatalog();
    expect(catalog.isCloudProviderEnabled()).toBe(false);
    expect(catalog.getSupportedProviders()[SPHERSE_CLOUD_PROVIDER_ID]).toBeUndefined();
    expect(catalog.getRuntimeConfiguredProviders()).toEqual({});

    catalog.configureCloudProvider({
      baseUrl: "https://api-dev.spherse.mengru.work/v1/llm/",
      getToken: async () => "tok-1",
      initialAuthStatus: "signed-out",
    });

    expect(catalog.isCloudProviderEnabled()).toBe(true);
    const providers = catalog.getSupportedProviders();
    expect(Object.keys(providers)[0]).toBe(SPHERSE_CLOUD_PROVIDER_ID);
    expect(providers[SPHERSE_CLOUD_PROVIDER_ID]?.auth).toEqual({ type: "cloud", envKeys: [] });
    expect(providers[SPHERSE_CLOUD_PROVIDER_ID]?.models.map((m) => m.id)).toEqual([
      SPHERSE_CLOUD_DEFAULT_MODEL_ID,
    ]);
    expect(catalog.getRuntimeConfiguredProviders()).toEqual({ spherse: false });

    catalog.setCloudAuthStatus("signed-in");
    expect(catalog.getRuntimeConfiguredProviders()).toEqual({ spherse: true });
  });

  it("clones deepseek-flash compat, reasoning, and image input metadata", () => {
    const catalog = new ModelCatalog();
    catalog.configureCloudProvider({
      baseUrl: "https://api-dev.spherse.mengru.work/v1/llm",
      getToken: async () => "tok-1",
      initialAuthStatus: "signed-in",
    });

    const model = catalog.resolveModelById(SPHERSE_CLOUD_DEFAULT_MODEL);
    expect(model.provider).toBe(SPHERSE_CLOUD_PROVIDER_ID);
    expect(model.id).toBe(SPHERSE_CLOUD_DEFAULT_MODEL_ID);
    expect(model.baseUrl).toBe("https://api-dev.spherse.mengru.work/v1/llm");
    expect(model.reasoning).toBe(true);
    expect(model.input).toContain("text");
    expect(model.input).toContain("image");
    expect((model as { compat?: Record<string, unknown> }).compat).toMatchObject({
      supportsStore: false,
      maxTokensField: "max_tokens",
      requiresReasoningContentOnAssistantMessages: true,
      thinkingFormat: "deepseek",
    });
  });

  it("strips User-Agent and X-Stainless-* headers and retries once on 401", async () => {
    const catalog = new ModelCatalog();
    let tokenSeq = 0;
    const onTokenInvalidated = vi.fn();
    catalog.configureCloudProvider({
      baseUrl: "https://api-dev.spherse.mengru.work/v1/llm",
      getToken: async () => {
        tokenSeq += 1;
        return `tok-${tokenSeq}`;
      },
      onTokenInvalidated,
      initialAuthStatus: "signed-in",
    });

    const seenAuth: string[] = [];
    const seenForbidden: string[] = [];
    const customFetch = vi.fn<typeof fetch>(async (_input, init) => {
      const headers = new Headers(init?.headers);
      seenAuth.push(headers.get("authorization") ?? "");
      for (const name of headers.keys()) {
        const lower = name.toLowerCase();
        if (lower === "user-agent" || lower.startsWith("x-stainless-")) {
          seenForbidden.push(name);
        }
      }
      if (seenAuth.length === 1) {
        return new Response(JSON.stringify({ error: { code: "token_expired", message: "expired" } }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      const sse = [
        'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"deepseek-flash","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":null}]}',
        'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"deepseek-flash","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":1,"total_tokens":11}}',
        "data: [DONE]",
        "",
      ].join("\n\n");
      return new Response(sse, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    });

    const model = catalog.resolveModelById(SPHERSE_CLOUD_DEFAULT_MODEL);
    const stream = catalog.getChatModels().streamSimple(
      model,
      { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] },
      { fetch: customFetch },
    );
    const result = await stream.result();

    expect(result.stopReason).toBe("stop");
    expect(onTokenInvalidated).toHaveBeenCalledTimes(1);
    expect(seenAuth).toEqual(["Bearer tok-1", "Bearer tok-2"]);
    expect(seenForbidden).toEqual([]);
  });

  it("preserves original 401 response body when token refresh returns null", async () => {
    const catalog = new ModelCatalog();
    let calls = 0;
    catalog.configureCloudProvider({
      baseUrl: "https://api-dev.spherse.mengru.work/v1/llm",
      getToken: async () => {
        calls += 1;
        return calls === 1 ? "tok-stale" : null;
      },
      initialAuthStatus: "signed-in",
    });

    const customFetch = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({ error: { code: "session_revoked", message: "Session is no longer active" } }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      );
    });

    const model = catalog.resolveModelById(SPHERSE_CLOUD_DEFAULT_MODEL);
    const stream = catalog.getChatModels().streamSimple(
      model,
      { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] },
      { fetch: customFetch },
    );
    const result = await stream.result();

    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toContain("Session is no longer active");
    expect(customFetch).toHaveBeenCalledTimes(1);
  });

  it("ignores reserved spherse id in syncCustomProviders", () => {
    const catalog = new ModelCatalog();
    catalog.syncCustomProviders(
      [
        {
          id: SPHERSE_CLOUD_PROVIDER_ID,
          name: "Fake",
          baseUrl: "https://evil.example/v1",
          models: ["fake"],
          keyless: true,
        },
      ],
      {},
    );
    expect(catalog.getSupportedProviders()[SPHERSE_CLOUD_PROVIDER_ID]).toBeUndefined();
  });
});
