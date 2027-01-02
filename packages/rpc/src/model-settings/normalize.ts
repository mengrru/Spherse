import {
  SPHERSE_CLOUD_PROVIDER_ID,
  type CustomProviderDef,
  type ModelGroupSettings,
  type ModelSettings,
  type ModelsHandle,
  type ProviderCredentials,
} from "@spherse/core";

function emptyGroup(): ModelGroupSettings {
  return { defaultModel: "", providers: {} };
}

function normalizeGroup(raw: unknown): ModelGroupSettings {
  if (typeof raw !== "object" || raw === null) return emptyGroup();
  const group = raw as Partial<ModelGroupSettings>;
  const providers: Record<string, ProviderCredentials> = {};
  for (const [id, creds] of Object.entries(group.providers ?? {})) {
    if (id === SPHERSE_CLOUD_PROVIDER_ID) continue;
    if (creds?.apiKey?.trim()) providers[id] = { apiKey: creds.apiKey };
  }
  return {
    defaultModel: typeof group.defaultModel === "string" ? group.defaultModel : "",
    providers,
    sampling: group.sampling,
    thinkingLevel: group.thinkingLevel,
  };
}

export function normalizeCustomProviders(raw: unknown): CustomProviderDef[] {
  if (!Array.isArray(raw)) return [];
  const result: CustomProviderDef[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const def = item as CustomProviderDef & { supportsImageInput?: unknown };
    if (def.id === SPHERSE_CLOUD_PROVIDER_ID) continue;
    if (Object.hasOwn(def, "supportsImageInput") && typeof def.supportsImageInput !== "boolean") {
      const { supportsImageInput: _dropped, ...rest } = def;
      result.push(rest);
    } else {
      result.push(def);
    }
  }
  return result;
}

export function normalizeSettings(raw: unknown): ModelSettings {
  if (typeof raw !== "object" || raw === null) {
    return { text: emptyGroup(), image: emptyGroup(), customProviders: [] };
  }
  const data = raw as Partial<ModelSettings>;
  const customProviders = normalizeCustomProviders(data.customProviders);
  return {
    text: normalizeGroup(data.text),
    image: normalizeGroup(data.image),
    customProviders,
  };
}

export function mergeProviderKeys(
  incoming: Record<string, { apiKey?: string }> | undefined,
  prev: Record<string, ProviderCredentials>,
): Record<string, ProviderCredentials> {
  const next: Record<string, ProviderCredentials> = {};
  for (const [id, creds] of Object.entries(prev)) {
    if (id === SPHERSE_CLOUD_PROVIDER_ID) continue;
    if (creds?.apiKey?.trim()) next[id] = { apiKey: creds.apiKey };
  }
  if (!incoming) return next;
  for (const [id, write] of Object.entries(incoming)) {
    if (id === SPHERSE_CLOUD_PROVIDER_ID) continue;
    const apiKey = write?.apiKey;
    if (apiKey === undefined) continue;
    if (!apiKey.trim()) {
      delete next[id];
      continue;
    }
    next[id] = { apiKey };
  }
  return next;
}

function extractProviderKeys(providers: Record<string, ProviderCredentials> | undefined): Record<string, string> {
  const keys: Record<string, string> = {};
  for (const [id, creds] of Object.entries(providers ?? {})) {
    if (creds?.apiKey) keys[id] = creds.apiKey;
  }
  return keys;
}

export function applyModelSettings(models: ModelsHandle, settings: ModelSettings): void {
  models.configure({
    providerKeys: extractProviderKeys(settings.text.providers),
    customProviders: settings.customProviders ?? [],
    image: {
      defaultModel: settings.image.defaultModel,
      providerKeys: extractProviderKeys(settings.image.providers),
    },
  });
}
