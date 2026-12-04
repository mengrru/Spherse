import { vi } from "vitest";
import type { ModelSettings, ModelsHandle, SessionsService } from "@spherse/core";
import type { ModelSettingsRequest } from "@spherse/contracts";
import type { RpcLogger } from "../../host/index.js";

export const EMPTY_SETTINGS: ModelSettings = {
  text: { defaultModel: "", providers: {} },
  image: { defaultModel: "", providers: {} },
  customProviders: [],
};

export function emptySettings(overrides?: Partial<ModelSettings>): ModelSettings {
  return {
    text: { defaultModel: "", providers: {} },
    image: { defaultModel: "", providers: {} },
    customProviders: [],
    ...overrides,
  };
}

export function writeRequest(
  overrides?: Partial<ModelSettingsRequest["models"]>,
  customProviders?: ModelSettingsRequest["customProviders"],
): ModelSettingsRequest {
  return {
    models: {
      text: { defaultModel: "", ...overrides?.text },
      image: { defaultModel: "", ...overrides?.image },
    },
    customProviders,
  };
}

export function createModels() {
  const configure = vi.fn();
  return { configure, models: { configure } as unknown as ModelsHandle };
}

export function createSessions() {
  return {
    setDefaultModel: vi.fn(),
    setSampling: vi.fn(),
    setThinkingLevel: vi.fn(),
  };
}

export type FakeSessions = ReturnType<typeof createSessions>;

export function toProject(sessions: FakeSessions): { sessions: SessionsService } {
  return { sessions: sessions as unknown as SessionsService };
}

export function createLogger() {
  const error = vi.fn<(obj: unknown, msg?: string) => void>();
  const noop = vi.fn<(obj: unknown, msg?: string) => void>();
  const logger: RpcLogger = { debug: noop, info: noop, warn: noop, error };
  return { logger, error };
}

export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export async function flushMicrotasks(rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}
