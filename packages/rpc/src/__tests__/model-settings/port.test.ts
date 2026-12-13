import { describe, expect, it, vi } from "vitest";
import type { ModelSettings } from "@spherse/core";
import type { ModelSettingsRequest, ModelSettingsResponse } from "@spherse/contracts";
import {
  createModelSettingsPort,
  createModelSettingsStore,
  createRunConfigFanout,
} from "../../model-settings/index.js";
import type { ModelSettingsStore, RunConfigChange } from "../../model-settings/index.js";
import { createLogger, createModels, createSessions, toProject, writeRequest } from "./fixtures.js";

const applied: ModelSettings = {
  text: {
    defaultModel: "demo/m1",
    providers: { demo: { apiKey: "sk-demo" } },
    sampling: { temperature: 0.5 },
    thinkingLevel: "low",
  },
  image: { defaultModel: "", providers: {} },
  customProviders: [],
};

const sanitized: ModelSettingsResponse = {
  models: {
    text: { defaultModel: "demo/m1", providers: { demo: { configured: true } }, sampling: { temperature: 0.5 }, thinkingLevel: "low" },
    image: { defaultModel: "", providers: {} },
  },
  customProviders: [],
};

function createHarness(options: { error?: Error } = {}) {
  const events: string[] = [];
  const applyUpdate = vi.fn(async (_request: ModelSettingsRequest) => {
    events.push("update");
    if (options.error) throw options.error;
    return applied;
  });
  const sanitize = vi.fn(() => {
    events.push("sanitize");
    return sanitized;
  });
  const store: ModelSettingsStore = { get: () => applied, applyUpdate, sanitize };
  const configure = vi.fn(() => {
    events.push("models");
  });
  const models = { configure } as unknown as ReturnType<typeof createModels>["models"];
  const onRunConfigChange = vi.fn((_next: RunConfigChange) => {
    events.push("runConfig");
  });
  const { logger, error } = createLogger();
  const port = createModelSettingsPort({ store, models, onRunConfigChange, logger });
  return { port, events, applyUpdate, sanitize, configure, onRunConfigChange, error };
}

describe("createModelSettingsPort", () => {
  it("sanitize delegates to the store", () => {
    const { port, sanitize } = createHarness();
    expect(port.sanitize()).toBe(sanitized);
    expect(sanitize).toHaveBeenCalledTimes(1);
  });

  it("apply runs update, models sync and runConfig fanout, then sanitizes, in that order", async () => {
    const { port, events, applyUpdate, configure, onRunConfigChange } = createHarness();
    const request = writeRequest({
      text: { defaultModel: "demo/m1", sampling: { temperature: 0.5 }, thinkingLevel: "low" },
    });

    const result = await port.apply(request);

    expect(applyUpdate).toHaveBeenCalledWith(request);
    expect(configure).toHaveBeenCalledWith({
      providerKeys: { demo: "sk-demo" },
      customProviders: [],
      image: { defaultModel: "", providerKeys: {} },
    });
    expect(onRunConfigChange).toHaveBeenCalledTimes(1);
    expect(onRunConfigChange).toHaveBeenCalledWith({
      defaultModel: "demo/m1",
      sampling: { temperature: 0.5 },
      thinkingLevel: "low",
    });
    expect(result).toBe(sanitized);
    expect(events).toEqual(["update", "models", "runConfig", "sanitize"]);
  });

  it("apply clears default model on open projects when defaultModel is empty", async () => {
    const next: ModelSettings = {
      text: { defaultModel: "", providers: {}, sampling: { temperature: 0.9 }, thinkingLevel: "off" },
      image: { defaultModel: "", providers: {} },
      customProviders: [],
    };
    const sessions = createSessions();
    const fanout = createRunConfigFanout({ listProjects: () => [toProject(sessions)] });
    const store: ModelSettingsStore = { get: () => next, applyUpdate: vi.fn(async () => next), sanitize: vi.fn(() => sanitized) };
    const port = createModelSettingsPort({ store, models: createModels().models, onRunConfigChange: fanout.onRunConfigChange });

    await port.apply(writeRequest());

    expect(sessions.setDefaultModel).toHaveBeenCalledWith(undefined);
    expect(sessions.setSampling).toHaveBeenCalledWith({ temperature: 0.9 });
    expect(sessions.setThinkingLevel).toHaveBeenCalledWith("off");
  });

  it("apply works without a runConfig fanout", async () => {
    const store = createModelSettingsStore();
    const { models, configure } = createModels();
    const port = createModelSettingsPort({ store, models });

    await port.apply(writeRequest({ text: { defaultModel: "m" } }));

    expect(configure).toHaveBeenCalledTimes(1);
    expect(store.get().text.defaultModel).toBe("m");
  });

  it("apply rejects and logs when the store update fails, without touching models or the fanout", async () => {
    const failure = new Error("disk full");
    const { port, configure, onRunConfigChange, error, sanitize } = createHarness({ error: failure });

    await expect(port.apply(writeRequest())).rejects.toBe(failure);

    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith({ err: failure }, "model settings apply failed");
    expect(configure).not.toHaveBeenCalled();
    expect(onRunConfigChange).not.toHaveBeenCalled();
    expect(sanitize).not.toHaveBeenCalled();
  });

  it("apply rejects without a logger when the store update fails", async () => {
    const failure = new Error("disk full");
    const store: ModelSettingsStore = {
      get: () => applied,
      applyUpdate: vi.fn(async () => {
        throw failure;
      }),
      sanitize: vi.fn(() => sanitized),
    };
    const { models, configure } = createModels();
    const port = createModelSettingsPort({ store, models });

    await expect(port.apply(writeRequest())).rejects.toBe(failure);
    expect(configure).not.toHaveBeenCalled();
  });

  it("round-trips settings without leaking api keys", async () => {
    const save = vi.fn((_next: ModelSettings) => {});
    const store = createModelSettingsStore({ save });
    const { models } = createModels();
    const port = createModelSettingsPort({ store, models });

    const result = await port.apply({
      models: {
        text: {
          defaultModel: "anthropic/claude-sonnet-4",
          providers: { anthropic: { apiKey: "sk-secret" } },
          sampling: { temperature: 0.4 },
          thinkingLevel: "high",
        },
        image: { defaultModel: "", providers: {} },
      },
    });

    const body = JSON.parse(JSON.stringify(result));
    expect(body.models.text.defaultModel).toBe("anthropic/claude-sonnet-4");
    expect(body.models.text.providers).toEqual({ anthropic: { configured: true } });
    expect(body.models.text.sampling).toEqual({ temperature: 0.4 });
    expect(body.models.text.thinkingLevel).toBe("high");
    expect(JSON.stringify(result)).not.toContain("sk-secret");
    expect(store.get().text.providers.anthropic?.apiKey).toBe("sk-secret");
    expect(save.mock.calls[0][0].text.providers.anthropic.apiKey).toBe("sk-secret");
  });

  it("clears the key when apiKey is empty", async () => {
    const store = createModelSettingsStore();
    const port = createModelSettingsPort({ store, models: createModels().models });

    await port.apply(writeRequest({ text: { defaultModel: "m", providers: { anthropic: { apiKey: "sk-secret" } } } }));
    const result = await port.apply(writeRequest({ text: { defaultModel: "m", providers: { anthropic: { apiKey: "" } } } }));

    expect(result.models.text.providers).toEqual({});
    expect(store.get().text.providers).toEqual({});
  });

  it("does not fail apply when a project rejects the runConfig change", async () => {
    const sessions = createSessions();
    sessions.setDefaultModel.mockImplementation(() => {
      throw new Error("project gone");
    });
    const { logger, error } = createLogger();
    const fanout = createRunConfigFanout({ listProjects: () => [toProject(sessions)], logger });
    const port = createModelSettingsPort({
      store: createModelSettingsStore(),
      models: createModels().models,
      onRunConfigChange: fanout.onRunConfigChange,
      logger,
    });

    const result = await port.apply(writeRequest({ text: { defaultModel: "demo/m1" } }));

    expect(result.models.text.defaultModel).toBe("demo/m1");
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith({ err: expect.any(Error) }, "failed to update default model for project");
    expect(fanout.defaults()).toStrictEqual({ defaultModel: "demo/m1" });
  });

  it("syncCloudAuth auto-sets default model when empty, preserves existing default, clears on logout, and never persists spherse keys", async () => {
    const saved: ModelSettings[] = [];
    const store = createModelSettingsStore({ save: (next) => { saved.push(next); } });
    let cloudStatus: "unknown" | "signed-in" | "signed-out" = "signed-out";
    const models = {
      configure: vi.fn(),
      isCloudProviderEnabled: () => true,
      setCloudAuthStatus: vi.fn((s: "unknown" | "signed-in" | "signed-out") => {
        cloudStatus = s;
      }),
      getRuntimeConfiguredProviders: () => ({ spherse: cloudStatus === "signed-in" }),
    } as unknown as ReturnType<typeof createModels>["models"];
    const sessions = createSessions();
    const fanout = createRunConfigFanout({ listProjects: () => [toProject(sessions)] });
    const port = createModelSettingsPort({ store, models, onRunConfigChange: fanout.onRunConfigChange });

    const r1 = await port.syncCloudAuth!(true);
    expect(r1).toEqual({ ok: true, defaultModel: "spherse/deepseek-flash" });
    expect(port.sanitize().models.text.providers.spherse).toEqual({ configured: true });
    expect(sessions.setDefaultModel).toHaveBeenLastCalledWith("spherse/deepseek-flash");

    await port.apply(writeRequest({
      text: {
        defaultModel: "openai/gpt-5",
        providers: { spherse: { apiKey: "should-not-persist" }, openai: { apiKey: "sk-1" } },
      },
    }));
    expect(store.get().text.providers.spherse).toBeUndefined();

    const r2 = await port.syncCloudAuth!(true);
    expect(r2).toEqual({ ok: true, defaultModel: "openai/gpt-5" });

    await port.apply(writeRequest({ text: { defaultModel: "spherse/deepseek-flash" } }));
    const r3 = await port.syncCloudAuth!(false);
    expect(r3).toEqual({ ok: true, defaultModel: "" });
    expect(port.sanitize().models.text.providers.spherse).toEqual({ configured: false });
    expect(sessions.setDefaultModel).toHaveBeenLastCalledWith(undefined);
    expect(saved.length).toBeGreaterThan(0);
  });
});
