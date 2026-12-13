import { parseCloudLlmTokenResponse } from "@spherse/contracts";

const TOKEN_REQUEST_TIMEOUT_MS = 10_000;
const TOKEN_REFRESH_SKEW_MS = 60_000;

export interface CloudTokenProviderOptions {
  apiBaseUrl: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export interface CloudTokenProvider {
  getToken(): Promise<string | null>;
  clear(): void;
}

export function createCloudTokenProvider(options: CloudTokenProviderOptions): CloudTokenProvider {
  const apiBase = options.apiBaseUrl.trim().replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const now = options.now ?? (() => Date.now());

  let generation = 0;
  let cachedToken: string | null = null;
  let expiresAtMs = 0;
  let inFlight: { gen: number; promise: Promise<string | null> } | null = null;

  const fetchToken = async (gen: number): Promise<string | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TOKEN_REQUEST_TIMEOUT_MS);
    try {
      const res = await fetchImpl(`${apiBase}/v1/auth/llm-token`, {
        method: "POST",
        credentials: "include",
        headers: {
          Accept: "application/json",
          "X-Spherse-Client": "browser",
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        if (gen === generation) {
          cachedToken = null;
          expiresAtMs = 0;
        }
        return null;
      }
      const parsed = parseCloudLlmTokenResponse(await res.json());
      if (gen !== generation) {
        return null;
      }
      const parsedExp = Date.parse(parsed.expiresAt);
      cachedToken = parsed.token;
      expiresAtMs = Number.isFinite(parsedExp) ? parsedExp : now() + 4 * 60_000;
      return cachedToken;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    async getToken() {
      if (cachedToken && expiresAtMs - now() > TOKEN_REFRESH_SKEW_MS) {
        return cachedToken;
      }
      const gen = generation;
      if (!inFlight || inFlight.gen !== gen) {
        const entry = {
          gen,
          promise: fetchToken(gen).finally(() => {
            if (inFlight === entry) {
              inFlight = null;
            }
          }),
        };
        inFlight = entry;
      }
      return inFlight.promise;
    },
    clear() {
      generation += 1;
      cachedToken = null;
      expiresAtMs = 0;
      inFlight = null;
    },
  };
}
