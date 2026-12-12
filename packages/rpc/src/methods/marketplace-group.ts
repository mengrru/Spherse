import {
  parseContract,
  RpcErrorCode,
  schemas,
  type MarketplaceProjectEntry,
  type MarketplaceProjectManifestResponse,
  type ProjectMarketplaceInstallResponse,
} from "@spherse/contracts";
import { RpcAppError } from "../host/errors.js";
import type { MarketplaceClient } from "../marketplace/client.js";
import type { PromptMarketplaceClient } from "../marketplace/prompts.js";
import { defineAppGroup } from "../registry/index.js";

export interface MarketplaceProjectInstallInput {
  entry: MarketplaceProjectEntry;
  zipBytes: Uint8Array;
  destDir?: string;
}

export interface MarketplaceGroupConfig {
  projectMarketplace: MarketplaceClient<MarketplaceProjectManifestResponse, MarketplaceProjectEntry>;
  promptMarketplace: PromptMarketplaceClient;
  validateInstallProjectParams?(params: { destDir?: string }): Promise<void> | void;
  installProject(input: MarketplaceProjectInstallInput): Promise<ProjectMarketplaceInstallResponse>;
}

export const marketplaceGroup = defineAppGroup<MarketplaceGroupConfig>({
  name: "rpc-marketplace",
  methods: {
    "marketplace.projects": (_ctx, config) => async () =>
      parseContract(schemas.marketplaceProjectManifestResponse, await config.projectMarketplace.getManifest()),
    "marketplace.installProject": (_ctx, config) => async (params) => {
      const manifest = await config.projectMarketplace.getManifest();
      const entry = manifest.projects.find((p) => p.name === params.name);
      if (!entry) {
        throw new RpcAppError(
          RpcErrorCode.AppNotFound,
          `Project "${params.name}" is not available in the marketplace`,
        );
      }
      if (entry.version !== params.version) {
        throw new RpcAppError(
          RpcErrorCode.AppInvalidState,
          "Marketplace manifest has been updated, please refresh and retry",
        );
      }
      await config.validateInstallProjectParams?.({ destDir: params.destDir });
      const zipBytes = await config.projectMarketplace.downloadZipBytes(entry);
      const result = await config.installProject({ entry, zipBytes, destDir: params.destDir });
      return parseContract(schemas.projectMarketplaceInstallResponse, result);
    },
    "marketplace.prompts": (_ctx, config) => async (params) =>
      parseContract(
        schemas.marketplacePromptManifestResponse,
        await config.promptMarketplace.getPrompts(params.language ?? "en-us"),
      ),
  },
});
