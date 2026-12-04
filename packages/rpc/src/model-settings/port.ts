import type { ModelsHandle } from "@spherse/core";
import type { ModelSettingsRequest, ModelSettingsResponse } from "@spherse/contracts";
import type { RpcLogger } from "../host/index.js";
import { applyModelSettings } from "./normalize.js";
import type { RunConfigChange } from "./run-config-fanout.js";
import type { ModelSettingsStore } from "./store.js";

export interface RpcModelSettingsPort {
  sanitize(): ModelSettingsResponse;
  apply(request: ModelSettingsRequest): Promise<ModelSettingsResponse>;
}

export interface ModelSettingsPortOptions {
  store: ModelSettingsStore;
  models: ModelsHandle;
  onRunConfigChange?: (next: RunConfigChange) => void;
  logger?: RpcLogger;
}

export function createModelSettingsPort(options: ModelSettingsPortOptions): RpcModelSettingsPort {
  const { store, models, onRunConfigChange, logger } = options;
  return {
    sanitize: () => store.sanitize(),
    apply: async (request) => {
      try {
        const next = await store.applyUpdate(request);
        applyModelSettings(models, next);
        onRunConfigChange?.({
          defaultModel: next.text.defaultModel,
          sampling: next.text.sampling,
          thinkingLevel: next.text.thinkingLevel,
        });
        return store.sanitize();
      } catch (err) {
        logger?.error({ err }, "model settings apply failed");
        throw err;
      }
    },
  };
}
