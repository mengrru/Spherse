import type { Static, TSchema } from "@sinclair/typebox";
import {
  parseContract,
  RpcErrorCode,
  schemas,
  type MarketplaceManifestResponse,
  type MarketplaceProjectEntry,
  type MarketplaceProjectManifestResponse,
  type MarketplaceSkillEntry,
} from "@spherse/contracts";
import { PROJECT_ZIP_LIMITS, SKILL_ZIP_LIMITS } from "@spherse/core";
import { RpcAppError } from "../host/errors.js";

export const OSS_BUCKET_BASE_URL =
  "https://mengru-open-source.oss-cn-beijing.aliyuncs.com/spherse";

export const DEFAULT_SKILL_MARKETPLACE_MANIFEST_URL = `${OSS_BUCKET_BASE_URL}/skills/manifest.json`;
export const DEFAULT_PROJECT_MARKETPLACE_MANIFEST_URL = `${OSS_BUCKET_BASE_URL}/projects/manifest.json`;
export const DEFAULT_PROMPT_MARKETPLACE_BASE_URL = `${OSS_BUCKET_BASE_URL}/prompts`;

const MANIFEST_CACHE_TTL_MS = 30_000;
const MANIFEST_FETCH_TIMEOUT_MS = 10_000;
const SKILL_ZIP_DOWNLOAD_TIMEOUT_MS = 60_000;
const PROJECT_ZIP_DOWNLOAD_TIMEOUT_MS = 300_000;
const MAX_MANIFEST_BYTES = 1024 * 1024;

export interface MarketplaceFetchInit {
  signal?: AbortSignal;
  redirect?: "error";
  headers?: Record<string, string>;
}

export type MarketplaceFetch = (url: string, init?: MarketplaceFetchInit) => Promise<Response>;

export interface MarketplaceZipEntry {
  name: string;
  zipUrl: string;
}

export interface MarketplaceClient<TManifest, TEntry extends MarketplaceZipEntry> {
  getManifest(): Promise<TManifest>;
  downloadZipBytes(entry: TEntry): Promise<Uint8Array>;
}

export interface MarketplaceClientOptions {
  fetchFn?: MarketplaceFetch;
  manifestUrl?: string;
  cacheTtlMs?: number;
  headers?: () => Record<string, string>;
}

export function buildMarketplaceFetchInit(
  timeoutMs: number,
  headersFn?: () => Record<string, string>,
): MarketplaceFetchInit {
  const init: MarketplaceFetchInit = {
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "error",
  };
  if (headersFn) {
    const resolved = headersFn();
    if (Object.keys(resolved).length > 0) {
      init.headers = resolved;
    }
  }
  return init;
}

export function parseDeclaredContentLength(res: Response): number | null {
  const raw = res.headers.get("content-length");
  if (raw === null || raw.trim() === "") return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export async function readBytesWithLimit(
  res: Response,
  maxBytes: number,
  messages: {
    noBody: string;
    tooLarge: (bytes?: number) => string;
    empty: string;
  },
): Promise<Uint8Array> {
  const declared = parseDeclaredContentLength(res);
  if (declared !== null && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new RpcAppError(RpcErrorCode.InternalError, messages.tooLarge(declared));
  }
  if (!res.body) {
    throw new RpcAppError(RpcErrorCode.InternalError, messages.noBody);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      received += value.byteLength;
      if (received > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new RpcAppError(RpcErrorCode.InternalError, messages.tooLarge());
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (received === 0) {
    throw new RpcAppError(RpcErrorCode.InternalError, messages.empty);
  }
  if (chunks.length === 1) return chunks[0];
  const merged = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

interface MarketplaceClientImplOptions<T extends TSchema> {
  fetchFn?: MarketplaceFetch;
  manifestUrl: string;
  manifestResponseSchema: T;
  maxZipBytes: number;
  zipDownloadTimeoutMs: number;
  cacheTtlMs?: number;
  headers?: () => Record<string, string>;
}

function createMarketplaceClientImpl<T extends TSchema, TEntry extends MarketplaceZipEntry>(
  options: MarketplaceClientImplOptions<T>,
): MarketplaceClient<Static<T>, TEntry> {
  const fetchFn: MarketplaceFetch = options.fetchFn ?? ((url, init) => fetch(url, init));
  const manifestUrl = options.manifestUrl;
  const cacheTtlMs = options.cacheTtlMs ?? MANIFEST_CACHE_TTL_MS;
  let cache: { manifest: Static<T>; expiresAt: number } | null = null;
  let inFlight: Promise<Static<T>> | null = null;

  function getManifest(): Promise<Static<T>> {
    if (cache && cache.expiresAt > Date.now()) return Promise.resolve(cache.manifest);
    if (inFlight) return inFlight;
    inFlight = fetchManifest().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  async function fetchManifest(): Promise<Static<T>> {
    let res: Response;
    try {
      res = await fetchFn(manifestUrl, buildMarketplaceFetchInit(MANIFEST_FETCH_TIMEOUT_MS, options.headers));
    } catch (err: unknown) {
      throw new RpcAppError(
        RpcErrorCode.InternalError,
        `Marketplace manifest fetch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new RpcAppError(RpcErrorCode.InternalError, `Marketplace manifest fetch failed: HTTP ${res.status}`);
    }

    let bytes: Uint8Array;
    try {
      bytes = await readBytesWithLimit(res, MAX_MANIFEST_BYTES, {
        noBody: "Marketplace manifest fetch returned no body",
        tooLarge: (declared) =>
          declared !== undefined
            ? `Marketplace manifest exceeds size limit (${declared} bytes)`
            : `Marketplace manifest exceeds size limit (${MAX_MANIFEST_BYTES} bytes)`,
        empty: "Marketplace manifest is empty",
      });
    } catch (err: unknown) {
      if (err instanceof RpcAppError) throw err;
      throw new RpcAppError(
        RpcErrorCode.InternalError,
        `Marketplace manifest fetch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    let data: unknown;
    try {
      data = JSON.parse(new TextDecoder("utf-8").decode(bytes));
    } catch (err: unknown) {
      throw new RpcAppError(
        RpcErrorCode.InternalError,
        `Marketplace manifest is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    try {
      const manifest = parseContract(options.manifestResponseSchema, data);
      cache = { manifest, expiresAt: Date.now() + cacheTtlMs };
      return manifest;
    } catch (err: unknown) {
      throw new RpcAppError(
        RpcErrorCode.InternalError,
        `Marketplace manifest is invalid: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return {
    getManifest,

    async downloadZipBytes(entry: TEntry): Promise<Uint8Array> {
      let entryUrl: URL;
      try {
        entryUrl = new URL(entry.zipUrl);
      } catch {
        throw new RpcAppError(RpcErrorCode.InternalError, `Marketplace zip URL is invalid: ${entry.zipUrl}`);
      }
      const allowedOrigin = new URL(manifestUrl).origin;
      if (entryUrl.origin !== allowedOrigin) {
        throw new RpcAppError(RpcErrorCode.InternalError, `Marketplace zip URL origin mismatch: ${entryUrl.origin}`);
      }

      let res: Response;
      try {
        res = await fetchFn(
          entry.zipUrl,
          buildMarketplaceFetchInit(options.zipDownloadTimeoutMs, options.headers),
        );
      } catch (err: unknown) {
        throw new RpcAppError(
          RpcErrorCode.InternalError,
          `Marketplace zip download failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new RpcAppError(RpcErrorCode.InternalError, `Marketplace zip download failed: HTTP ${res.status}`);
      }

      try {
        return await readBytesWithLimit(res, options.maxZipBytes, {
          noBody: `Marketplace zip download returned no body: ${entry.name}`,
          tooLarge: () => `Marketplace zip exceeds size limit: ${entry.name}`,
          empty: `Marketplace zip is empty: ${entry.name}`,
        });
      } catch (err: unknown) {
        if (err instanceof RpcAppError) throw err;
        throw new RpcAppError(
          RpcErrorCode.InternalError,
          `Marketplace zip download failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
  };
}

export function createSkillMarketplaceClient(
  options?: MarketplaceClientOptions,
): MarketplaceClient<MarketplaceManifestResponse, MarketplaceSkillEntry> {
  return createMarketplaceClientImpl<typeof schemas.marketplaceManifestResponse, MarketplaceSkillEntry>({
    fetchFn: options?.fetchFn,
    manifestUrl: options?.manifestUrl ?? DEFAULT_SKILL_MARKETPLACE_MANIFEST_URL,
    manifestResponseSchema: schemas.marketplaceManifestResponse,
    maxZipBytes: SKILL_ZIP_LIMITS.maxZipBytes,
    zipDownloadTimeoutMs: SKILL_ZIP_DOWNLOAD_TIMEOUT_MS,
    cacheTtlMs: options?.cacheTtlMs,
    headers: options?.headers,
  });
}

export function createProjectMarketplaceClient(
  options?: MarketplaceClientOptions,
): MarketplaceClient<MarketplaceProjectManifestResponse, MarketplaceProjectEntry> {
  return createMarketplaceClientImpl<typeof schemas.marketplaceProjectManifestResponse, MarketplaceProjectEntry>({
    fetchFn: options?.fetchFn,
    manifestUrl: options?.manifestUrl ?? DEFAULT_PROJECT_MARKETPLACE_MANIFEST_URL,
    manifestResponseSchema: schemas.marketplaceProjectManifestResponse,
    maxZipBytes: PROJECT_ZIP_LIMITS.maxZipBytes,
    zipDownloadTimeoutMs: PROJECT_ZIP_DOWNLOAD_TIMEOUT_MS,
    cacheTtlMs: options?.cacheTtlMs,
    headers: options?.headers,
  });
}
