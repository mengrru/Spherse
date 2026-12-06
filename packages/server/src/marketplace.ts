import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  RpcErrorCode,
  type MarketplaceManifestResponse,
  type MarketplaceProjectEntry,
  type MarketplaceProjectManifestResponse,
  type MarketplaceSkillEntry,
  type ProjectMarketplaceInstallResponse,
} from "@spherse/contracts";
import { installMarketplaceProjectZipBytes } from "@spherse/core/node";
import { RpcAppError } from "@spherse/rpc/host";
import {
  createProjectMarketplaceClient,
  createSkillMarketplaceClient,
  DEFAULT_PROJECT_MARKETPLACE_MANIFEST_URL,
  DEFAULT_SKILL_MARKETPLACE_MANIFEST_URL,
  OSS_BUCKET_BASE_URL,
  type MarketplaceClient,
  type MarketplaceFetch,
} from "@spherse/rpc/marketplace";
import type { MarketplaceProjectInstallInput } from "@spherse/rpc/methods";
import { getAppVersion } from "./server-info.js";

export { OSS_BUCKET_BASE_URL };

export const MARKETPLACE_MANIFEST_URL =
  process.env.SPHERSE_MARKETPLACE_MANIFEST_URL ?? DEFAULT_SKILL_MARKETPLACE_MANIFEST_URL;

export const PROJECT_MARKETPLACE_MANIFEST_URL =
  process.env.SPHERSE_PROJECT_MARKETPLACE_MANIFEST_URL ?? DEFAULT_PROJECT_MARKETPLACE_MANIFEST_URL;

export function marketplaceUserAgent(): string {
  const version = getAppVersion()?.trim() || "dev";
  return `spherse-marketplace/${version} (${os.platform()} ${os.release()})`;
}

export type MarketplaceService<TManifest, TEntry extends { name: string; zipUrl: string }> =
  MarketplaceClient<TManifest, TEntry>;

const userAgentHeaders = (): Record<string, string> => ({ "User-Agent": marketplaceUserAgent() });

export function createMarketplaceService(options?: {
  fetchFn?: MarketplaceFetch;
  manifestUrl?: string;
  cacheTtlMs?: number;
}): MarketplaceService<MarketplaceManifestResponse, MarketplaceSkillEntry> {
  return createSkillMarketplaceClient({
    fetchFn: options?.fetchFn,
    manifestUrl: options?.manifestUrl ?? MARKETPLACE_MANIFEST_URL,
    cacheTtlMs: options?.cacheTtlMs,
    headers: userAgentHeaders,
  });
}

export function createProjectMarketplaceService(options?: {
  fetchFn?: MarketplaceFetch;
  manifestUrl?: string;
  cacheTtlMs?: number;
}): MarketplaceService<MarketplaceProjectManifestResponse, MarketplaceProjectEntry> {
  return createProjectMarketplaceClient({
    fetchFn: options?.fetchFn,
    manifestUrl: options?.manifestUrl ?? PROJECT_MARKETPLACE_MANIFEST_URL,
    cacheTtlMs: options?.cacheTtlMs,
    headers: userAgentHeaders,
  });
}

export async function validateServerProjectInstallParams(params: { destDir?: string }): Promise<void> {
  if (typeof params.destDir !== "string" || !path.isAbsolute(params.destDir)) {
    throw new RpcAppError(RpcErrorCode.InvalidParams, "destDir must be an absolute path");
  }
  const destStat = await fs.stat(params.destDir).catch(() => null);
  if (!destStat?.isDirectory()) {
    throw new RpcAppError(RpcErrorCode.InvalidParams, `destDir is not a directory: ${params.destDir}`);
  }
}

export async function installServerMarketplaceProject(
  input: MarketplaceProjectInstallInput,
): Promise<ProjectMarketplaceInstallResponse> {
  if (typeof input.destDir !== "string") {
    throw new RpcAppError(RpcErrorCode.InvalidParams, "destDir must be an absolute path");
  }
  const result = await installMarketplaceProjectZipBytes(input.zipBytes, input.destDir);
  return { projectRoot: result.projectRoot };
}

export const marketplaceService: MarketplaceService<MarketplaceManifestResponse, MarketplaceSkillEntry> =
  createMarketplaceService();

export const projectMarketplaceService: MarketplaceService<
  MarketplaceProjectManifestResponse,
  MarketplaceProjectEntry
> = createProjectMarketplaceService();
