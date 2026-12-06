import { Type } from "@sinclair/typebox";
import {
  parseContract,
  RpcErrorCode,
  schemas,
  type MarketplaceManifestResponse,
  type MarketplaceSkillEntry,
} from "@spherse/contracts";
import { RpcAppError } from "../host/errors.js";
import type { MarketplaceClient } from "../marketplace/client.js";
import { defineProjectGroup, method } from "../registry/index.js";

export interface SkillsMarketplaceInstallGroupConfig {
  skillsMarketplace: MarketplaceClient<MarketplaceManifestResponse, MarketplaceSkillEntry>;
}

export const skillsMarketplaceInstallGroup = defineProjectGroup<SkillsMarketplaceInstallGroupConfig>({
  name: "rpc-skills-marketplace-install",
  inject: ["project"],
  methods: {
    "skills.installMarketplace": method(
      Type.Object(
        { projectId: Type.String(), name: Type.String(), version: Type.String() },
        { additionalProperties: false },
      ),
      (ctx, config) => {
        const project = ctx.project;
        const { skillsMarketplace } = config;
        return async (params) => {
          const manifest = await skillsMarketplace.getManifest();
          const entry = manifest.skills.find((s) => s.name === params.name);
          if (!entry) {
            throw new RpcAppError(
              RpcErrorCode.AppNotFound,
              `Skill "${params.name}" is not available in the marketplace`,
            );
          }
          if (entry.version !== params.version) {
            throw new RpcAppError(
              RpcErrorCode.AppInvalidState,
              "Marketplace manifest has been updated, please refresh and retry",
            );
          }
          const zipBytes = await skillsMarketplace.downloadZipBytes(entry);
          const skill = await project.skill.installSkillBytes(zipBytes, { overwrite: true });
          return parseContract(schemas.skillDefinition, skill);
        };
      },
    ),
  },
});
