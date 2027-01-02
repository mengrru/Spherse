import { afterEach, describe, expect, it } from "vitest";
import type { ModelsHandle } from "@spherse/core";
import { parseContract, schemas, type CustomProviderDefContract, type ModelSettingsRequest } from "@spherse/contracts";
import { createModelSettingsPort, createModelSettingsStore } from "../../../model-settings/index.js";
import { settingsGlobalGroup } from "../../../methods/settings-global-group.js";
import { appHarnessPool } from "./app-test-support.js";

const CUSTOM_PROVIDER: CustomProviderDefContract = {
  id: "demo-local",
  name: "Demo Local",
  baseUrl: "http://127.0.0.1:9/v1",
  models: ["m1"],
  keyless: false,
};

const REQUEST: ModelSettingsRequest = {
  models: {
    text: {
      defaultModel: "openai/gpt-4o",
      providers: { openai: { apiKey: "sk-test-openai" }, "demo-local": { apiKey: "sk-demo" } },
      sampling: { temperature: 0.3 },
      thinkingLevel: "low",
    },
    image: { defaultModel: "", providers: { zhipu: { apiKey: "sk-image" } } },
  },
  customProviders: [CUSTOM_PROVIDER],
};

const SECRET_KEYS = ["sk-test-openai", "sk-demo", "sk-image"];

function providerApiKey(models: ModelsHandle): string | undefined {
  const service = models as unknown as { getProviderApiKey(providerId: string): string | undefined };
  return service.getProviderApiKey("openai");
}

describe("rpc-settings-global group", () => {
  const pool = appHarnessPool();
  afterEach(() => pool.disposeAll());

  async function mount() {
    const host = await pool.newHost();
    const store = createModelSettingsStore();
    const modelSettings = createModelSettingsPort({ store, models: host.models });
    const harness = await pool.attach(host, { groups: [settingsGlobalGroup], config: { modelSettings } });
    return { ...harness, store, modelSettings, openAiKey: () => providerApiKey(host.models) };
  }

  it("is a required group injecting models, configured with the model settings port", () => {
    expect(settingsGlobalGroup.name).toBe("rpc-settings-global");
    expect(settingsGlobalGroup.inject).toEqual(["models"]);
    expect(settingsGlobalGroup.optional).toBe(false);
    expect([...settingsGlobalGroup.methodSchemas.keys()]).toEqual([
      "settings.supportedProviders",
      "settings.imageProviders",
      "settings.getModels",
      "settings.updateModels",
      "settings.syncCloudAuth",
    ]);
  });

  it("settings.supportedProviders serves the text catalog of the host's own models", async () => {
    const harness = await mount();

    const frame = await harness.call("settings.supportedProviders");
    const catalog = frame.data as Record<string, { id: string; name: string; auth: unknown; models: unknown[] }>;

    expect(frame).toEqual({
      type: "result",
      id: 1,
      ok: true,
      data: parseContract(schemas.providerCatalog, harness.host.models.getSupportedProviders()),
    });
    expect(Object.keys(catalog)).toEqual(expect.arrayContaining(["openai", "anthropic"]));
    for (const [key, item] of Object.entries(catalog)) {
      expect(item.id).toBe(key);
      expect(typeof item.name).toBe("string");
      expect(item.auth).toMatchObject({ type: expect.any(String), envKeys: expect.any(Array) });
      expect(item.models.length).toBeGreaterThan(0);
    }
  });

  it("settings.imageProviders serves the image catalog of the host's own models", async () => {
    const harness = await mount();

    const frame = await harness.call("settings.imageProviders");
    const catalog = frame.data as Record<string, { id: string; name: string; auth: unknown; models: unknown[] }>;

    expect(frame).toEqual({
      type: "result",
      id: 1,
      ok: true,
      data: parseContract(schemas.providerCatalog, harness.host.models.getImageSupportedProviders()),
    });
    expect(Object.keys(catalog).length).toBeGreaterThan(0);
    expect(Object.keys(catalog)).not.toEqual(Object.keys(harness.host.models.getSupportedProviders()));
    for (const [key, item] of Object.entries(catalog)) {
      expect(item.id).toBe(key);
      expect(item.auth).toMatchObject({ type: "apiKey" });
      expect(item.models.length).toBeGreaterThan(0);
    }
  });

  it("settings.getModels returns the sanitized view of an untouched store", async () => {
    const harness = await mount();

    expect(await harness.call("settings.getModels")).toEqual({
      type: "result",
      id: 1,
      ok: true,
      data: {
        models: {
          text: { defaultModel: "", providers: {} },
          image: { defaultModel: "", providers: {} },
        },
        customProviders: [],
      },
    });
  });

  it("settings.getModels accepts a call without params", async () => {
    const harness = await mount();

    expect(await harness.call("settings.getModels")).toMatchObject({ ok: true });
  });

  it("settings.updateModels stores the keys and configures the host's models, without echoing a key", async () => {
    const harness = await mount();
    expect(harness.openAiKey()).toBeUndefined();
    expect(harness.host.models.getSupportedProviders()["demo-local"]).toBeUndefined();

    const frame = await harness.call("settings.updateModels", REQUEST);

    expect(frame).toEqual({
      type: "result",
      id: 1,
      ok: true,
      data: {
        models: {
          text: {
            defaultModel: "openai/gpt-4o",
            providers: { openai: { configured: true }, "demo-local": { configured: true } },
            sampling: { temperature: 0.3 },
            thinkingLevel: "low",
          },
          image: { defaultModel: "", providers: { zhipu: { configured: true } } },
        },
        customProviders: [CUSTOM_PROVIDER],
      },
    });
    for (const secret of SECRET_KEYS) {
      expect(JSON.stringify(frame)).not.toContain(secret);
    }
    expect(harness.store.get().text.providers).toEqual({
      openai: { apiKey: "sk-test-openai" },
      "demo-local": { apiKey: "sk-demo" },
    });
    expect(harness.openAiKey()).toBe("sk-test-openai");
    expect(harness.host.models.getSupportedProviders()["demo-local"]).toMatchObject({
      id: "demo-local",
      custom: true,
      keyless: false,
      baseUrl: CUSTOM_PROVIDER.baseUrl,
      models: [expect.objectContaining({ id: "m1", provider: "demo-local" })],
    });
  });

  it("the custom provider registered through settings.updateModels shows up in settings.supportedProviders", async () => {
    const harness = await mount();

    await harness.call("settings.updateModels", REQUEST);
    const frame = await harness.call("settings.supportedProviders");

    expect(frame).toMatchObject({
      ok: true,
      data: {
        "demo-local": {
          id: "demo-local",
          custom: true,
          keyless: false,
          models: [expect.objectContaining({ id: "m1", input: ["text"] })],
        },
      },
    });
  });

  it("propagates custom provider supportsImageInput through settings.updateModels, settings.getModels, and settings.supportedProviders", async () => {
    const harness = await mount();
    const visionProvider: CustomProviderDefContract = { ...CUSTOM_PROVIDER, supportsImageInput: true };

    const updated = await harness.call("settings.updateModels", {
      ...REQUEST,
      customProviders: [visionProvider],
    });
    expect(updated).toMatchObject({ ok: true, data: { customProviders: [visionProvider] } });

    const fetched = await harness.call("settings.getModels");
    expect(fetched).toMatchObject({ ok: true, data: { customProviders: [visionProvider] } });

    const supported = await harness.call("settings.supportedProviders");
    expect(supported).toMatchObject({
      ok: true,
      data: {
        "demo-local": {
          id: "demo-local",
          models: [expect.objectContaining({ id: "m1", input: ["text", "image"] })],
        },
      },
    });

    const invalid = await harness.call("settings.updateModels", {
      ...REQUEST,
      customProviders: [{ ...CUSTOM_PROVIDER, supportsImageInput: "yes" }],
    });
    expect(invalid).toEqual({
      type: "result",
      id: 4,
      ok: false,
      error: { code: -32602, message: "Invalid params for settings.updateModels" },
    });
  });

  it("settings.getModels reflects an update without the keys", async () => {
    const harness = await mount();

    await harness.call("settings.updateModels", REQUEST);
    const frame = await harness.call("settings.getModels");

    expect(frame).toMatchObject({
      ok: true,
      data: {
        models: {
          text: {
            defaultModel: "openai/gpt-4o",
            providers: { openai: { configured: true }, "demo-local": { configured: true } },
            sampling: { temperature: 0.3 },
            thinkingLevel: "low",
          },
          image: { defaultModel: "", providers: { zhipu: { configured: true } } },
        },
        customProviders: [CUSTOM_PROVIDER],
      },
    });
    for (const secret of SECRET_KEYS) {
      expect(JSON.stringify(frame)).not.toContain(secret);
    }
  });

  it("settings.getModels reports an unconfigured provider as not configured", async () => {
    const harness = await mount();
    await harness.call("settings.updateModels", {
      models: {
        text: { defaultModel: "demo-local/m1" },
        image: { defaultModel: "" },
      },
      customProviders: [CUSTOM_PROVIDER],
    });

    expect(await harness.call("settings.getModels")).toMatchObject({
      ok: true,
      data: {
        models: {
          text: { defaultModel: "demo-local/m1", providers: {} },
          image: { providers: {} },
        },
        customProviders: [CUSTOM_PROVIDER],
      },
    });
  });

  it.each([
    ["missing models", {}],
    ["missing image group", { models: { text: { defaultModel: "openai/gpt-4o" } } }],
    ["non-string default model", { models: { text: { defaultModel: 7, providers: {} }, image: { defaultModel: "" } } }],
    ["unknown thinking level", {
      models: { text: { defaultModel: "openai/gpt-4o", thinkingLevel: "max" }, image: { defaultModel: "" } },
    }],
    ["non-string api key", {
      models: { text: { defaultModel: "openai/gpt-4o", providers: { openai: { apiKey: 1 } } }, image: { defaultModel: "" } },
    }],
  ])("settings.updateModels rejects an invalid payload (%s) and leaves the stored settings alone", async (_label, params) => {
    const harness = await mount();
    await harness.call("settings.updateModels", REQUEST);
    const before = harness.store.get();
    const configuredBefore = harness.openAiKey();

    const frame = await harness.call("settings.updateModels", params);

    expect(frame).toEqual({
      type: "result",
      id: 2,
      ok: false,
      error: { code: -32602, message: "Invalid params for settings.updateModels" },
    });
    expect(harness.store.get()).toBe(before);
    expect(harness.openAiKey()).toBe(configuredBefore);
  });

  it("keeps the failure when the model settings port rejects", async () => {
    const failure = new Error("disk full");
    const harness = await pool.create({
      groups: [settingsGlobalGroup],
      config: {
        modelSettings: {
          sanitize: () => ({ models: { text: { defaultModel: "", providers: {} }, image: { defaultModel: "", providers: {} } }, customProviders: [] }),
          apply: async () => {
            throw failure;
          },
        },
      },
    });

    expect(await harness.call("settings.updateModels", REQUEST)).toEqual({
      type: "result",
      id: 1,
      ok: false,
      error: { code: -32603, message: "disk full" },
    });
  });
});
