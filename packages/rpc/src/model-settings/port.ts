import {
  SPHERSE_CLOUD_DEFAULT_MODEL,
  SPHERSE_CLOUD_PROVIDER_ID,
  type ModelsHandle,
} from "@spherse/core";
import type { ModelSettingsRequest, ModelSettingsResponse } from "@spherse/contracts";
import type { RpcLogger } from "../host/index.js";
import { applyModelSettings } from "./normalize.js";
import type { RunConfigChange } from "./run-config-fanout.js";
import type { ModelSettingsStore } from "./store.js";

export interface RpcModelSettingsPort {
  sanitize(): ModelSettingsResponse;
  apply(request: ModelSettingsRequest): Promise<ModelSettingsResponse>;
  syncCloudAuth?(authenticated: boolean): Promise<{ ok: boolean; defaultModel: string }>;
}

export interface ModelSettingsPortOptions {
  store: ModelSettingsStore;
  models: ModelsHandle;
  onRunConfigChange?: (next: RunConfigChange) => void;
  onCloudAuthChange?: (authenticated: boolean) => void;
  logger?: RpcLogger;
}

const SPHERSE_MODEL_PREFIX = `${SPHERSE_CLOUD_PROVIDER_ID}/`;

export function createModelSettingsPort(options: ModelSettingsPortOptions): RpcModelSettingsPort {
  const { store, models, onRunConfigChange, onCloudAuthChange, logger } = options;

  const sanitizeWithRuntime = (): ModelSettingsResponse => {
    const base = store.sanitize();
    const runtime = models.getRuntimeConfiguredProviders?.();
    if (!runtime || Object.keys(runtime).length === 0) return base;
    const providers = { ...base.models.text.providers };
    for (const [id, configured] of Object.entries(runtime)) {
      providers[id] = { configured };
    }
    return {
      ...base,
      models: {
        ...base.models,
        text: {
          ...base.models.text,
          providers,
        },
      },
    };
  };

  const apply = async (request: ModelSettingsRequest): Promise<ModelSettingsResponse> => {
    try {
      const next = await store.applyUpdate(request);
      applyModelSettings(models, next);
      onRunConfigChange?.({
        defaultModel: next.text.defaultModel,
        sampling: next.text.sampling,
        thinkingLevel: next.text.thinkingLevel,
      });
      return sanitizeWithRuntime();
    } catch (err) {
      logger?.error({ err }, "model settings apply failed");
      throw err;
    }
  };

  return {
    sanitize: sanitizeWithRuntime,
    apply,
    syncCloudAuth: async (authenticated: boolean) => {
      onCloudAuthChange?.(authenticated);
      if (!models.isCloudProviderEnabled?.()) {
        return { ok: true, defaultModel: store.get().text.defaultModel };
      }
      models.setCloudAuthStatus?.(authenticated ? "signed-in" : "signed-out");

      const buildRequest = (current: ReturnType<ModelSettingsStore["get"]>): ModelSettingsRequest | null => {
        let nextDefault = current.text.defaultModel;
        if (authenticated && !current.text.defaultModel.trim()) {
          nextDefault = SPHERSE_CLOUD_DEFAULT_MODEL;
        } else if (!authenticated && current.text.defaultModel.startsWith(SPHERSE_MODEL_PREFIX)) {
          nextDefault = "";
        }
        if (nextDefault === current.text.defaultModel) return null;
        return {
          models: {
            text: {
              defaultModel: nextDefault,
              sampling: current.text.sampling,
              thinkingLevel: current.text.thinkingLevel,
            },
            image: {
              defaultModel: current.image.defaultModel,
            },
          },
          customProviders: current.customProviders,
        };
      };

      if (store.applyTransform) {
        const { changed, settings: next } = await store.applyTransform(buildRequest);
        if (changed) {
          applyModelSettings(models, next);
          onRunConfigChange?.({
            defaultModel: next.text.defaultModel,
            sampling: next.text.sampling,
            thinkingLevel: next.text.thinkingLevel,
          });
        }
        return { ok: true, defaultModel: next.text.defaultModel };
      }

      const fallbackReq = buildRequest(store.get());
      if (fallbackReq) {
        await apply(fallbackReq);
      }
      return { ok: true, defaultModel: store.get().text.defaultModel };
    },
  };
}
