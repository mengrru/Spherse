import { SPHERSE_CLOUD_PROVIDER_ID, type ModelSettings, type ProviderCredentials } from "@spherse/core";
import type { ModelSettingsRequest, ModelSettingsResponse } from "@spherse/contracts";
import { mergeProviderKeys, normalizeSettings } from "./normalize.js";

export interface ModelSettingsStore {
  get(): ModelSettings;
  sanitize(): ModelSettingsResponse;
  applyUpdate(request: ModelSettingsRequest): Promise<ModelSettings>;
  applyTransform?(
    transform: (current: ModelSettings) => ModelSettingsRequest | null,
  ): Promise<{ changed: boolean; settings: ModelSettings }>;
}

export interface ModelSettingsStoreOptions {
  initial?: unknown;
  save?: (next: ModelSettings) => void | Promise<void>;
}

function toConfiguredMap(providers: Record<string, ProviderCredentials>): Record<string, { configured: boolean }> {
  const map: Record<string, { configured: boolean }> = {};
  for (const [id, creds] of Object.entries(providers)) {
    map[id] = { configured: Boolean(creds?.apiKey?.trim()) };
  }
  return map;
}

function sanitizeSettings(settings: ModelSettings): ModelSettingsResponse {
  return {
    models: {
      text: {
        defaultModel: settings.text.defaultModel,
        providers: toConfiguredMap(settings.text.providers),
        sampling: settings.text.sampling,
        thinkingLevel: settings.text.thinkingLevel,
      },
      image: {
        defaultModel: settings.image.defaultModel,
        providers: toConfiguredMap(settings.image.providers),
      },
    },
    customProviders: settings.customProviders,
  };
}

function mergeUpdate(request: ModelSettingsRequest, prev: ModelSettings): ModelSettings {
  return {
    text: {
      defaultModel: request.models.text.defaultModel,
      providers: mergeProviderKeys(request.models.text.providers, prev.text.providers),
      sampling: request.models.text.sampling,
      thinkingLevel: request.models.text.thinkingLevel,
    },
    image: {
      defaultModel: request.models.image.defaultModel,
      providers: mergeProviderKeys(request.models.image.providers, prev.image.providers),
    },
    customProviders: (request.customProviders ?? prev.customProviders).filter(
      (c) => c.id !== SPHERSE_CLOUD_PROVIDER_ID,
    ),
  };
}

export function createModelSettingsStore(options: ModelSettingsStoreOptions = {}): ModelSettingsStore {
  const save = options.save;
  let settings = normalizeSettings(options.initial);
  let chain: Promise<unknown> = Promise.resolve();

  return {
    get: () => settings,
    sanitize: () => sanitizeSettings(settings),
    applyUpdate(request) {
      const step = async (): Promise<ModelSettings> => {
        const next = mergeUpdate(request, settings);
        if (save) await save(next);
        settings = next;
        return next;
      };
      const pending = chain.then(step, step);
      chain = pending.catch(() => undefined);
      return pending;
    },
    applyTransform(transform) {
      const step = async (): Promise<{ changed: boolean; settings: ModelSettings }> => {
        const request = transform(settings);
        if (!request) return { changed: false, settings };
        const next = mergeUpdate(request, settings);
        if (save) await save(next);
        settings = next;
        return { changed: true, settings: next };
      };
      const pending = chain.then(step, step);
      chain = pending.catch(() => undefined);
      return pending;
    },
  };
}
