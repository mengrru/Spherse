import { describe, expect, it } from "vitest";
import { createAgentHost } from "@spherse/core";
import { applyModelSettings, normalizeSettings } from "../../model-settings/index.js";
import { createModels, EMPTY_SETTINGS, emptySettings } from "./fixtures.js";

const customDef = {
  id: "custom-x",
  name: "X",
  baseUrl: "https://x.example",
  models: ["x/x-mini"],
  keyless: true,
};

describe("normalizeSettings", () => {
  it("falls back to empty settings for non-object content", () => {
    for (const raw of [undefined, null, "{not json", 42, ""]) {
      expect(normalizeSettings(raw)).toEqual(EMPTY_SETTINGS);
    }
  });

  it("passes already normalized persisted content through unchanged", () => {
    const raw = JSON.parse(
      JSON.stringify({
        text: {
          defaultModel: "anthropic/claude-sonnet-4",
          providers: { anthropic: { apiKey: "sk-real" } },
          sampling: { temperature: 0.5 },
          thinkingLevel: "high",
        },
        image: { defaultModel: "openai/gpt-image-2", providers: { openai: { apiKey: "img-key" } } },
        customProviders: [customDef],
      }),
    );
    expect(normalizeSettings(raw)).toEqual(raw);
  });

  it("keeps only providers whose apiKey is non-blank and keeps the key as written", () => {
    const { text } = normalizeSettings({
      text: {
        providers: {
          anthropic: { apiKey: " sk-real " },
          blank: { apiKey: "" },
          spaces: { apiKey: "   " },
          empty: {},
        },
      },
    });
    expect(text.providers).toEqual({ anthropic: { apiKey: " sk-real " } });
  });

  it("passes sampling and thinkingLevel through untouched", () => {
    const sampling = { temperature: 0.5, topP: 0.9 };
    expect(normalizeSettings({ text: { sampling, thinkingLevel: "high" } }).text.sampling).toBe(sampling);
    expect(normalizeSettings({ text: { sampling, thinkingLevel: "high" } }).text.thinkingLevel).toBe("high");
    const absent = normalizeSettings({ text: { defaultModel: "m" } }).text;
    expect(absent.sampling).toBeUndefined();
    expect(absent.thinkingLevel).toBeUndefined();
  });

  it("falls back to an empty group for malformed groups", () => {
    const { text, image } = normalizeSettings({ text: { defaultModel: 123 }, image: null });
    expect(text).toEqual({ defaultModel: "", providers: {} });
    expect(image).toEqual({ defaultModel: "", providers: {} });
    expect(normalizeSettings({ text: "oops" }).text).toEqual({ defaultModel: "", providers: {} });
  });

  it("keeps customProviders only when they are an array and drops non-object entries", () => {
    expect(normalizeSettings({ customProviders: [customDef] }).customProviders).toEqual([customDef]);
    expect(normalizeSettings({ customProviders: [null, [], "bad", 123, customDef] }).customProviders).toEqual([customDef]);
    expect(normalizeSettings({ customProviders: "oops" }).customProviders).toEqual([]);
    expect(normalizeSettings({ customProviders: null }).customProviders).toEqual([]);
  });

  it("preserves boolean supportsImageInput and strips non-boolean values without mutating input", () => {
    const enabled = { ...customDef, supportsImageInput: true };
    const disabled = { ...customDef, id: "custom-d", supportsImageInput: false };
    expect(normalizeSettings({ customProviders: [enabled, disabled] }).customProviders).toEqual([enabled, disabled]);

    for (const bad of ["true", 1, null, undefined]) {
      const dirty = { ...customDef, supportsImageInput: bad };
      const normalized = normalizeSettings({ customProviders: [dirty] }).customProviders;
      expect(normalized).toEqual([customDef]);
      expect(Object.hasOwn(normalized[0], "supportsImageInput")).toBe(false);
      expect(Object.hasOwn(dirty, "supportsImageInput")).toBe(true);
      expect(dirty.supportsImageInput).toBe(bad);
    }
  });

  it("is idempotent", () => {
    const raw = {
      text: { defaultModel: "m", providers: { anthropic: { apiKey: "sk-real" } }, sampling: { temperature: 0.5 } },
      image: { providers: { blank: { apiKey: "  " } } },
      customProviders: [customDef],
    };
    const once = normalizeSettings(raw);
    expect(normalizeSettings(once)).toEqual(once);
  });
});

describe("applyModelSettings", () => {
  it("hands text provider keys to the models service and never writes process.env", () => {
    const { models, configure } = createModels();
    const original = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "original-shell-key";
    try {
      applyModelSettings(
        models,
        emptySettings({ text: { defaultModel: "m", providers: { anthropic: { apiKey: "sk-from-settings" } } } }),
      );
      expect(configure).toHaveBeenCalledWith({
        providerKeys: { anthropic: "sk-from-settings" },
        customProviders: [],
        image: { defaultModel: "", providerKeys: {} },
      });
      expect(process.env.ANTHROPIC_API_KEY).toBe("original-shell-key");

      applyModelSettings(models, emptySettings({ text: { defaultModel: "m", providers: {} } }));
      expect(configure).toHaveBeenLastCalledWith({
        providerKeys: {},
        customProviders: [],
        image: { defaultModel: "", providerKeys: {} },
      });
      expect(process.env.ANTHROPIC_API_KEY).toBe("original-shell-key");
    } finally {
      if (original === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = original;
    }
  });

  it("passes the image default model and image provider keys to the models service", () => {
    const { models, configure } = createModels();
    applyModelSettings(
      models,
      emptySettings({ image: { defaultModel: "openai/gpt-image-2", providers: { openai: { apiKey: "img-key" } } } }),
    );
    expect(configure).toHaveBeenCalledWith({
      providerKeys: {},
      customProviders: [],
      image: { defaultModel: "openai/gpt-image-2", providerKeys: { openai: "img-key" } },
    });

    applyModelSettings(models, emptySettings());
    expect(configure).toHaveBeenLastCalledWith({
      providerKeys: {},
      customProviders: [],
      image: { defaultModel: "", providerKeys: {} },
    });
  });

  it("registers custom providers on the agent host models service", async () => {
    const host = await createAgentHost();
    try {
      const def = {
        id: "custom-y",
        name: "Y",
        baseUrl: "https://y.example/v1",
        models: ["y/y-pro"],
        keyless: false,
        supportsImageInput: true,
      };
      applyModelSettings(
        host.models,
        emptySettings({
          text: { defaultModel: "", providers: { "custom-y": { apiKey: "sk-custom" } } },
          customProviders: [def],
        }),
      );
      const supported = host.models.getSupportedProviders();
      expect(supported["custom-y"]).toBeDefined();
      expect(supported["custom-y"].models.map((m) => m.id)).toContain("y/y-pro");
      expect(supported["custom-y"].models[0].input).toEqual(["text", "image"]);
    } finally {
      await host.dispose();
    }
  });
});
