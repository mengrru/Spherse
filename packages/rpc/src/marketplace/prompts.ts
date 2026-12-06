import {
  parseContract,
  RpcErrorCode,
  schemas,
  type MarketplacePromptManifestResponse,
} from "@spherse/contracts";
import { RpcAppError } from "../host/errors.js";
import {
  buildMarketplaceFetchInit,
  DEFAULT_PROMPT_MARKETPLACE_BASE_URL,
  readBytesWithLimit,
  type MarketplaceFetch,
} from "./client.js";

const PROMPTS_CACHE_TTL_MS = 30_000;
const PROMPTS_FETCH_TIMEOUT_MS = 10_000;
const MAX_PROMPTS_JSON_BYTES = 5 * 1024 * 1024;

export interface PromptMarketplaceClient {
  getPrompts(language: string): Promise<MarketplacePromptManifestResponse>;
}

export interface PromptMarketplaceClientOptions {
  fetchFn?: MarketplaceFetch;
  baseUrl?: string;
  cacheTtlMs?: number;
  headers?: () => Record<string, string>;
}

export function promptFallbackChain(language: string): string[] {
  const isZhFamily = language === "zh" || language.startsWith("zh-");
  const chain = [language];
  if (isZhFamily && language !== "zh-cn") chain.push("zh-cn");
  if (!chain.includes("en-us")) chain.push("en-us");
  if (!chain.includes("zh-cn")) chain.push("zh-cn");
  return chain;
}

export function createPromptMarketplaceClient(
  options?: PromptMarketplaceClientOptions,
): PromptMarketplaceClient {
  const fetchFn: MarketplaceFetch = options?.fetchFn ?? ((url, init) => fetch(url, init));
  const baseUrl = (options?.baseUrl ?? DEFAULT_PROMPT_MARKETPLACE_BASE_URL).replace(/\/+$/, "");
  const cacheTtlMs = options?.cacheTtlMs ?? PROMPTS_CACHE_TTL_MS;
  const cache = new Map<string, { manifest: MarketplacePromptManifestResponse; expiresAt: number }>();
  const inFlight = new Map<string, Promise<MarketplacePromptManifestResponse>>();

  async function fetchLanguageManifest(language: string): Promise<MarketplacePromptManifestResponse | null> {
    const url = `${baseUrl}/${language}.json`;
    let res: Response;
    try {
      res = await fetchFn(url, buildMarketplaceFetchInit(PROMPTS_FETCH_TIMEOUT_MS, options?.headers));
    } catch (err: unknown) {
      throw new RpcAppError(
        RpcErrorCode.InternalError,
        `Prompt marketplace fetch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (res.status === 404) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new RpcAppError(RpcErrorCode.InternalError, `Prompt marketplace fetch failed: HTTP ${res.status}`);
    }

    let bytes: Uint8Array;
    try {
      bytes = await readBytesWithLimit(res, MAX_PROMPTS_JSON_BYTES, {
        noBody: "Prompt marketplace fetch returned no body",
        tooLarge: (declared) =>
          declared !== undefined
            ? `Prompt marketplace payload exceeds size limit (${declared} bytes)`
            : `Prompt marketplace payload exceeds size limit (${MAX_PROMPTS_JSON_BYTES} bytes)`,
        empty: "Prompt marketplace payload is empty",
      });
    } catch (err: unknown) {
      if (err instanceof RpcAppError) throw err;
      throw new RpcAppError(
        RpcErrorCode.InternalError,
        `Prompt marketplace fetch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    let data: unknown;
    try {
      data = JSON.parse(new TextDecoder("utf-8").decode(bytes));
    } catch (err: unknown) {
      throw new RpcAppError(
        RpcErrorCode.InternalError,
        `Prompt marketplace payload is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    try {
      return parseContract(schemas.marketplacePromptManifestResponse, data);
    } catch (err: unknown) {
      throw new RpcAppError(
        RpcErrorCode.InternalError,
        `Prompt marketplace payload is invalid: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async function resolvePrompts(language: string): Promise<MarketplacePromptManifestResponse> {
    for (const candidate of promptFallbackChain(language)) {
      const manifest = await fetchLanguageManifest(candidate);
      if (manifest) {
        cache.set(language, { manifest, expiresAt: Date.now() + cacheTtlMs });
        return manifest;
      }
    }
    throw new RpcAppError(
      RpcErrorCode.AppNotFound,
      `No prompt templates available for language "${language}" or its fallbacks`,
    );
  }

  return {
    getPrompts(language: string): Promise<MarketplacePromptManifestResponse> {
      const cached = cache.get(language);
      if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.manifest);
      const existing = inFlight.get(language);
      if (existing) return existing;
      const promise = resolvePrompts(language).finally(() => {
        inFlight.delete(language);
      });
      inFlight.set(language, promise);
      return promise;
    },
  };
}
