import { describe, it, expect, beforeAll } from "vitest";
import { ENABLED_IMAGE_PROVIDERS, ENABLED_PROVIDERS } from "../../../services/models/catalog.js";
import type { ProviderCatalog } from "../../../types.js";
import { createModels } from "./helpers.js";

const EXPECTED_ENV_KEYS: Record<string, string[]> = {
  openai: ["OPENAI_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
  google: ["GEMINI_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  zai: ["ZAI_API_KEY"],
  minimax: ["MINIMAX_API_KEY"],
  "minimax-cn": ["MINIMAX_CN_API_KEY"],
  xiaomi: ["XIAOMI_API_KEY"],
  moonshotai: ["MOONSHOT_API_KEY"],
  "moonshotai-cn": ["MOONSHOT_API_KEY"],
  xai: ["XAI_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  "kimi-coding": ["KIMI_API_KEY"],
  "opencode-go": ["OPENCODE_API_KEY"],
};

describe("getSupportedProviders catalog", () => {
  let catalog: ProviderCatalog;

  beforeAll(async () => {
    catalog = (await createModels()).getSupportedProviders();
  });

  it("exposes every ENABLED_PROVIDERS entry with at least one model", () => {
    for (const id of ENABLED_PROVIDERS) {
      expect(catalog[id], `provider ${id} missing from catalog`).toBeDefined();
      expect(catalog[id].models.length, `provider ${id} has no models`).toBeGreaterThan(0);
    }
  });

  it("maps each provider to the correct env key for env injection", () => {
    for (const [id, envKeys] of Object.entries(EXPECTED_ENV_KEYS)) {
      expect(catalog[id].auth.envKeys, `provider ${id} env keys`).toEqual(envKeys);
    }
  });

  it("classifies all enabled providers as apiKey auth type", () => {
    for (const id of ENABLED_PROVIDERS) {
      expect(catalog[id].auth.type, `provider ${id} auth type`).toBe("apiKey");
    }
  });

  it("does not leak providers that are not enabled", () => {
    expect(catalog["github-copilot"]).toBeUndefined();
    expect(catalog["groq"]).toBeUndefined();
    expect(catalog["together"]).toBeUndefined();
    expect(catalog["mistral"]).toBeUndefined();
    expect(catalog["fireworks"]).toBeUndefined();
    expect(catalog["cerebras"]).toBeUndefined();
    expect(catalog["nvidia"]).toBeUndefined();
  });
});

describe("getImageSupportedProviders catalog", () => {
  let imageCatalog: ProviderCatalog;

  beforeAll(async () => {
    imageCatalog = (await createModels()).getImageSupportedProviders();
  });

  it("exposes zhipu, openai, openrouter, google and seedream image providers", () => {
    expect(imageCatalog["zhipu"]).toBeDefined();
    expect(imageCatalog["openai"]).toBeDefined();
    expect(imageCatalog["openrouter"]).toBeDefined();
    expect(imageCatalog["google"]).toBeDefined();
    expect(imageCatalog["seedream"]).toBeDefined();
    expect(imageCatalog["google"].models.map((m) => m.id)).toEqual([
      "gemini-2.5-flash-image",
      "gemini-3-pro-image-preview",
      "gemini-3.1-flash-image-preview",
    ]);
  });

  it("exposes only ENABLED_IMAGE_PROVIDERS and does not leak builtin providers like radius", () => {
    expect(Object.keys(imageCatalog).sort()).toEqual([...ENABLED_IMAGE_PROVIDERS].sort());
    expect(imageCatalog["radius"]).toBeUndefined();
  });

  it("registers seedream with 5 models, display name and shared env key", () => {
    const seedream = imageCatalog["seedream"];
    expect(seedream.models).toHaveLength(5);
    expect(seedream.name).toBe("Seedream");
    expect(seedream.auth.type).toBe("apiKey");
    expect(seedream.auth.envKeys).toEqual(["SPHERSE_IMAGE_API_KEY"]);
    expect(seedream.models.every((m) => m.provider === "seedream" && m.api === "seedream-images")).toBe(
      true,
    );
  });
});
