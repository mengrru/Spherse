import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ModelSettings } from "@spherse/core";
import type { ModelSettingsRequest } from "@spherse/contracts";
import { createNodeModelSettingsStore } from "../model-settings.js";

const EMPTY_SETTINGS: ModelSettings = {
  text: { defaultModel: "", providers: {} },
  image: { defaultModel: "", providers: {} },
  customProviders: [],
};

interface WriteRequestOverrides {
  text?: Partial<ModelSettingsRequest["models"]["text"]>;
  image?: Partial<ModelSettingsRequest["models"]["image"]>;
}

function writeRequest(overrides?: WriteRequestOverrides, customProviders?: ModelSettingsRequest["customProviders"]): ModelSettingsRequest {
  return {
    models: {
      text: { defaultModel: "", ...overrides?.text },
      image: { defaultModel: "", ...overrides?.image },
    },
    customProviders,
  };
}

const dirs: string[] = [];

function createDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-model-settings-"));
  dirs.push(dir);
  return dir;
}

function createWarnLogger() {
  return { warn: vi.fn() };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) {
    fs.chmodSync(dir, 0o700);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("createNodeModelSettingsStore", () => {
  it("defaults to empty settings when no file exists", () => {
    const store = createNodeModelSettingsStore();
    expect(store.get()).toEqual(EMPTY_SETTINGS);
    expect(store.sanitize().models.text.providers).toEqual({});
  });

  it("loads persisted settings from disk synchronously at creation", () => {
    const dir = createDir();
    const filePath = path.join(dir, "model-settings.json");
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        text: { defaultModel: "anthropic/claude-sonnet-4", providers: { anthropic: { apiKey: "sk-real" } }, sampling: { temperature: 0.5 } },
        image: { defaultModel: "", providers: {} },
        customProviders: [],
      }),
    );
    const store = createNodeModelSettingsStore({ filePath });
    expect(store.get().text.providers.anthropic?.apiKey).toBe("sk-real");
    expect(store.sanitize().models.text.providers).toEqual({ anthropic: { configured: true } });
  });

  it("stays silent when the configured file does not exist yet", () => {
    const dir = createDir();
    const filePath = path.join(dir, "nested", "model-settings.json");
    const logger = createWarnLogger();
    const store = createNodeModelSettingsStore({ filePath, logger });
    expect(store.get()).toEqual(EMPTY_SETTINGS);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(dir, "nested"))).toBe(false);
  });

  it("falls back to defaults on a corrupt file and logs the failure", () => {
    const dir = createDir();
    const filePath = path.join(dir, "model-settings.json");
    fs.writeFileSync(filePath, "{not json");
    const logger = createWarnLogger();
    const store = createNodeModelSettingsStore({ filePath, logger });
    expect(store.get()).toEqual(EMPTY_SETTINGS);
    expect(store.get().text.defaultModel).toBe("");
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][0]).toMatchObject({ filePath, err: expect.any(Error) });
  });

  it("falls back to defaults when the persisted content cannot be normalized", () => {
    const dir = createDir();
    const filePath = path.join(dir, "model-settings.json");
    fs.writeFileSync(filePath, JSON.stringify({ text: { providers: { demo: { apiKey: 5 } } } }));
    const logger = createWarnLogger();
    const store = createNodeModelSettingsStore({ filePath, logger });
    expect(store.get()).toEqual(EMPTY_SETTINGS);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("merges api keys with tri-state semantics", async () => {
    const dir = createDir();
    const filePath = path.join(dir, "model-settings.json");
    const store = createNodeModelSettingsStore({ filePath });

    await store.applyUpdate(writeRequest({ text: { defaultModel: "m", providers: { anthropic: { apiKey: "sk-one" }, openai: { apiKey: "sk-two" } } } }));
    expect(store.get().text.providers).toEqual({
      anthropic: { apiKey: "sk-one" },
      openai: { apiKey: "sk-two" },
    });

    await store.applyUpdate(writeRequest({ text: { providers: { anthropic: { apiKey: "sk-new" }, openai: { apiKey: "" }, deepseek: {} } } }));
    expect(store.get().text.providers).toEqual({
      anthropic: { apiKey: "sk-new" },
    });
    expect(store.sanitize().models.text.providers).toEqual({
      anthropic: { configured: true },
    });

    const persisted = JSON.parse(fs.readFileSync(filePath, "utf-8"));
    expect(persisted.text.providers.anthropic.apiKey).toBe("sk-new");
  });

  it("replaces non-secret fields with incoming values", async () => {
    const dir = createDir();
    const store = createNodeModelSettingsStore({ filePath: path.join(dir, "model-settings.json") });

    await store.applyUpdate(writeRequest({ text: { defaultModel: "a", sampling: { temperature: 1 }, thinkingLevel: "high" } }));
    await store.applyUpdate(writeRequest({ text: { defaultModel: "" } }));
    const group = store.get().text;
    expect(group.defaultModel).toBe("");
    expect(group.sampling).toBeUndefined();
    expect(group.thinkingLevel).toBeUndefined();
  });

  it("replaces customProviders when present and keeps them when absent", async () => {
    const store = createNodeModelSettingsStore();
    const def = {
      id: "custom-x",
      name: "X",
      baseUrl: "https://x.example",
      models: ["x/x-mini"],
      keyless: true,
    };
    await store.applyUpdate(writeRequest(undefined, [def]));
    expect(store.get().customProviders).toEqual([def]);
    await store.applyUpdate(writeRequest());
    expect(store.get().customProviders).toEqual([def]);
    await store.applyUpdate(writeRequest(undefined, []));
    expect(store.get().customProviders).toEqual([]);
  });

  it("in-memory mode does not touch disk", async () => {
    const store = createNodeModelSettingsStore();
    await store.applyUpdate(writeRequest({ text: { defaultModel: "m" } }));
    expect(store.get().text.defaultModel).toBe("m");
  });

  it("writes atomically through a tmp file that is renamed over the target", async () => {
    const dir = createDir();
    const filePath = path.join(dir, "nested", "model-settings.json");
    const renameSync = vi.spyOn(fs, "renameSync");
    const store = createNodeModelSettingsStore({ filePath });

    await store.applyUpdate(writeRequest({ text: { defaultModel: "first" } }));

    expect(renameSync).toHaveBeenCalledTimes(1);
    const [tmp, target] = renameSync.mock.calls[0].map(String);
    expect(path.basename(tmp)).toMatch(/^model-settings\.json\.\d+\.\d+\.tmp$/);
    expect(path.dirname(tmp)).toBe(path.dirname(filePath));
    expect(target).toBe(filePath);
    expect(fs.readdirSync(path.dirname(filePath))).toEqual(["model-settings.json"]);
    expect(JSON.parse(fs.readFileSync(filePath, "utf-8")).text.defaultModel).toBe("first");
  });

  it("keeps previous settings in memory when persistence fails and leaves no tmp file behind", async () => {
    const dir = createDir();
    const filePath = path.join(dir, "model-settings.json");
    const store = createNodeModelSettingsStore({ filePath });
    await store.applyUpdate(writeRequest({ text: { defaultModel: "first" } }));
    fs.chmodSync(dir, 0o500);
    try {
      await expect(store.applyUpdate(writeRequest({ text: { defaultModel: "second" } }))).rejects.toThrow();
      expect(store.get().text.defaultModel).toBe("first");
      expect(fs.readdirSync(dir)).toEqual(["model-settings.json"]);
    } finally {
      fs.chmodSync(dir, 0o700);
    }
  });
});
