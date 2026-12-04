import fs from "node:fs/promises";
import path from "node:path";
import { Type } from "@sinclair/typebox";
import { parseContract, schemas } from "@spherse/contracts";
import { installMarketplaceProjectZip } from "@spherse/core/node";
import { RpcAppError } from "@spherse/rpc/host";
import { defineAppGroup, method } from "@spherse/rpc/registry";
import type { MarketplaceService } from "../marketplace.js";
import type { PromptMarketplaceService } from "../prompt-marketplace.js";
import type { MarketplaceProjectEntry, MarketplaceProjectManifestResponse } from "@spherse/contracts";

export interface MarketplaceGroupConfig {
  projectMarketplace: MarketplaceService<MarketplaceProjectManifestResponse, MarketplaceProjectEntry>;
  promptMarketplace: PromptMarketplaceService;
}

export const marketplaceGroup = defineAppGroup<MarketplaceGroupConfig>({
  name: "rpc-marketplace",
  methods: {
    "marketplace.projects": method(
      Type.Object({}, { additionalProperties: false }),
      (_ctx, config) => async () =>
        parseContract(schemas.marketplaceProjectManifestResponse, await config.projectMarketplace.getManifest()),
    ),
    "marketplace.installProject": method(
      Type.Object(
        { name: Type.String(), version: Type.String(), destDir: Type.String() },
        { additionalProperties: false },
      ),
      (_ctx, config) => async (params) => {
        const manifest = await config.projectMarketplace.getManifest();
        const entry = manifest.projects.find((p) => p.name === params.name);
        if (!entry) {
          throw new RpcAppError(100, `Project "${params.name}" is not available in the marketplace`);
        }
        if (entry.version !== params.version) {
          throw new RpcAppError(102, "Marketplace manifest has been updated, please refresh and retry");
        }
        if (!path.isAbsolute(params.destDir)) {
          throw new RpcAppError(-32602, "destDir must be an absolute path");
        }
        const destStat = await fs.stat(params.destDir).catch(() => null);
        if (!destStat?.isDirectory()) {
          throw new RpcAppError(-32602, `destDir is not a directory: ${params.destDir}`);
        }
        const zipPath = await config.projectMarketplace.downloadZip(entry);
        try {
          const result = await installMarketplaceProjectZip(zipPath, params.destDir);
          return parseContract(schemas.projectMarketplaceInstallResponse, { projectRoot: result.projectRoot });
        } finally {
          await fs.rm(zipPath, { force: true });
        }
      },
    ),
    "marketplace.prompts": method(
      Type.Object({ language: Type.Optional(Type.String({ pattern: "^[a-z]{2}(-[a-z]{2})?$" })) }, {
        additionalProperties: false,
      }),
      (_ctx, config) => async (params) =>
        parseContract(
          schemas.marketplacePromptManifestResponse,
          await config.promptMarketplace.getPrompts(params.language ?? "en-us"),
        ),
    ),
  },
});
