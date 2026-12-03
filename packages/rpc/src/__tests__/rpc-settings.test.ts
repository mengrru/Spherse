import { describe, expect, it, vi } from "vitest";
import { settingsMethods } from "../methods/settings.js";
import { callMethod, createRpcHarness } from "../testing.js";

const textCatalog = {
  openai: {
    id: "openai",
    name: "OpenAI",
    auth: { type: "apiKey" as const, envKeys: ["OPENAI_API_KEY"] },
    models: [
      {
        id: "gpt-4o",
        name: "GPT-4o",
        provider: "openai",
        api: "openai-responses",
        reasoning: false,
        input: ["text"],
        contextWindow: 128000,
        maxTokens: 16384,
      },
    ],
  },
};

const imageCatalog = {
  zhipu: {
    id: "zhipu",
    name: "智谱",
    auth: { type: "apiKey" as const, envKeys: [] },
    models: [
      {
        id: "cogview-4",
        name: "CogView-4",
        provider: "zhipu",
        api: "openai-completions",
        reasoning: false,
        input: ["text"],
      },
    ],
  },
};

function createSettingsHarness(overrides: { image?: unknown } = {}) {
  const getSupportedProviders = vi.fn(() => textCatalog);
  const getImageSupportedProviders = vi.fn(() => overrides.image ?? imageCatalog);
  const harness = createRpcHarness({
    methods: {
      "settings.supportedProviders": settingsMethods["settings.supportedProviders"],
      "settings.imageProviders": settingsMethods["settings.imageProviders"],
    },
    registry: { getSupportedProviders, getImageSupportedProviders },
  });
  return { harness, getSupportedProviders, getImageSupportedProviders };
}

describe("rpc settings provider methods", () => {
  it("settings.supportedProviders serves the registry text catalog", async () => {
    const { harness, getSupportedProviders, getImageSupportedProviders } = createSettingsHarness();

    const frame = await callMethod(harness, "settings.supportedProviders", {});

    expect(frame.ok).toBe(true);
    expect(frame.data).toEqual(textCatalog);
    expect(getSupportedProviders).toHaveBeenCalledTimes(1);
    expect(getImageSupportedProviders).not.toHaveBeenCalled();
  });

  it("settings.imageProviders serves the registry image catalog", async () => {
    const { harness, getSupportedProviders, getImageSupportedProviders } = createSettingsHarness();

    const frame = await callMethod(harness, "settings.imageProviders", {});

    expect(frame.ok).toBe(true);
    expect(frame.data).toEqual(imageCatalog);
    expect(getImageSupportedProviders).toHaveBeenCalledTimes(1);
    expect(getSupportedProviders).not.toHaveBeenCalled();
  });

  it("rejects an image catalog that violates the provider catalog contract", async () => {
    const { harness } = createSettingsHarness({ image: { broken: { id: "broken" } } });

    const frame = await callMethod(harness, "settings.imageProviders", {});

    expect(frame.ok).toBe(false);
    expect(frame.error?.message).toMatch(/Invalid payload/);
  });
});
