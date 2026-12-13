import { describe, expect, it, vi } from "vitest";
import type { ModelSettingsRequest } from "@spherse/contracts";
import type { ModelSettings, ModelsHandle, SessionsService } from "@spherse/core";
import { createModelSettingsPort, createRunConfigFanout, type RunConfigChange } from "@spherse/rpc/model-settings";
import { createNodeModelSettingsStore } from "../model-settings.js";

function createDeps() {
  const store = createNodeModelSettingsStore();
  const sessions = { setDefaultModel: vi.fn(), setSampling: vi.fn(), setThinkingLevel: vi.fn() };
  const fanout = createRunConfigFanout({
    listProjects: () => [{ sessions: sessions as unknown as SessionsService }],
  });
  const onRunConfigChange = vi.fn((next: RunConfigChange) => fanout.onRunConfigChange(next));
  const models = { configure: vi.fn() } as unknown as ModelsHandle;
  const port = createModelSettingsPort({ store, models, onRunConfigChange });
  return { store, sessions, onRunConfigChange, models, port };
}

function writeRequest(text: Partial<ModelSettings["text"]>): ModelSettingsRequest {
  return {
    models: {
      text: { defaultModel: "demo/m1", ...text },
      image: { defaultModel: "" },
    },
  };
}

describe("server model settings port wiring", () => {
  it("sanitize delegates to the store", () => {
    const { store, port } = createDeps();
    const sanitize = vi.spyOn(store, "sanitize");
    const result = port.sanitize();
    expect(sanitize).toHaveBeenCalledTimes(1);
    expect(result).toEqual(store.sanitize());
  });

  it("apply runs update, models sync and runConfig fanout, then sanitizes", async () => {
    const { store, sessions, onRunConfigChange, models, port } = createDeps();
    const request = writeRequest({
      providers: { demo: { apiKey: "sk-demo" } },
      sampling: { temperature: 0.5 },
      thinkingLevel: "low",
    });
    const result = await port.apply(request);

    expect(store.get().text).toMatchObject({ defaultModel: "demo/m1", sampling: { temperature: 0.5 }, thinkingLevel: "low" });
    expect(models.configure).toHaveBeenCalledWith({
      providerKeys: { demo: "sk-demo" },
      customProviders: [],
      image: { defaultModel: "", providerKeys: {} },
    });
    expect(onRunConfigChange).toHaveBeenCalledWith({ defaultModel: "demo/m1", sampling: { temperature: 0.5 }, thinkingLevel: "low" });
    expect(sessions.setDefaultModel).toHaveBeenCalledWith("demo/m1");
    expect(sessions.setSampling).toHaveBeenCalledWith({ temperature: 0.5 });
    expect(sessions.setThinkingLevel).toHaveBeenCalledWith("low");
    expect(result).toEqual(store.sanitize());
  });

  it("apply clears default model with undefined when empty while still fanning out sampling and thinking level", async () => {
    const { sessions, port } = createDeps();
    await port.apply(writeRequest({ defaultModel: "", sampling: { temperature: 0.9 }, thinkingLevel: "off" }));

    expect(sessions.setDefaultModel).toHaveBeenCalledWith(undefined);
    expect(sessions.setSampling).toHaveBeenCalledWith({ temperature: 0.9 });
    expect(sessions.setThinkingLevel).toHaveBeenCalledWith("off");
  });
});
