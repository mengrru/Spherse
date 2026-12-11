import { lazy } from "react";

const CHUNK_RELOAD_STORAGE_KEY = "spherse:chunk-reload";
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;
const RETRY_DELAY_MS = 200;

const CHUNK_ERROR_PATTERNS = [
  /Failed to fetch dynamically imported module/i,
  /Importing a module script failed/i,
  /error loading dynamically imported module/i,
  /ChunkLoadError/i,
  /Loading chunk [\w-]+ failed/i,
  /^TypeError:\s*Load failed$/i,
];

export function isChunkLoadError(err: unknown): boolean {
  const message =
    err instanceof Error
      ? `${err.name}: ${err.message}`
      : typeof err === "string"
        ? err
        : "";
  return CHUNK_ERROR_PATTERNS.some((re) => re.test(message));
}

export interface LazyRetryDeps {
  delay?: (ms: number) => Promise<void>;
  now?: () => number;
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  reload?: () => void;
}

function defaultDelay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getSafeSessionStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}

export async function loadWithRetry<T>(
  loader: () => Promise<T>,
  deps: LazyRetryDeps = {},
): Promise<T> {
  try {
    return await loader();
  } catch (firstErr) {
    if (!isChunkLoadError(firstErr)) throw firstErr;
    const delay = deps.delay ?? defaultDelay;
    await delay(RETRY_DELAY_MS);
    try {
      return await loader();
    } catch (secondErr) {
      if (!isChunkLoadError(secondErr)) throw secondErr;
      const now = deps.now ?? (() => Date.now());
      const storage = deps.storage !== undefined ? deps.storage : getSafeSessionStorage();
      const reload =
        deps.reload ??
        (typeof window !== "undefined" ? () => window.location.reload() : undefined);

      if (reload && storage) {
        let shouldReload = false;
        try {
          const lastReloadAt = Number(storage.getItem(CHUNK_RELOAD_STORAGE_KEY) ?? "0") || 0;
          const current = now();
          if (current - lastReloadAt > CHUNK_RELOAD_COOLDOWN_MS) {
            storage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(current));
            shouldReload = true;
          }
        } catch {
          shouldReload = false;
        }
        if (shouldReload) {
          reload();
          return new Promise<T>(() => {});
        }
      }
      throw secondErr;
    }
  }
}

export const lazyWithRetry: typeof lazy = (loader) => lazy(() => loadWithRetry(loader));
