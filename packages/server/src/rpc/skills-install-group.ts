import fs from "node:fs/promises";
import { Type } from "@sinclair/typebox";
import { parseContract, schemas } from "@spherse/contracts";
import { RpcAppError } from "@spherse/rpc/host";
import { defineProjectGroup, method } from "@spherse/rpc/registry";
import { marketplaceService } from "../marketplace.js";

export const skillsInstallGroup = defineProjectGroup({
  name: "rpc-skills-install",
  inject: ["project"],
  methods: {
    "skills.install": method(
      Type.Object({ projectId: Type.String(), zipPath: Type.String() }, { additionalProperties: false }),
      (ctx) => {
        const project = ctx.project;
        return async (params) =>
          parseContract(schemas.skillDefinition, await project.skill.installSkill(params.zipPath));
      },
    ),
    "skills.installMarketplace": method(
      Type.Object(
        { projectId: Type.String(), name: Type.String(), version: Type.String() },
        { additionalProperties: false },
      ),
      (ctx) => {
        const project = ctx.project;
        return async (params) => {
          const manifest = await marketplaceService.getManifest();
          const entry = manifest.skills.find((s) => s.name === params.name);
          if (!entry) {
            throw new RpcAppError(100, `Skill "${params.name}" is not available in the marketplace`);
          }
          if (entry.version !== params.version) {
            throw new RpcAppError(102, "Marketplace manifest has been updated, please refresh and retry");
          }
          const zipPath = await marketplaceService.downloadZip(entry);
          try {
            const skill = await project.skill.installSkill(zipPath, { overwrite: true });
            return parseContract(schemas.skillDefinition, skill);
          } finally {
            await fs.rm(zipPath, { force: true });
          }
        };
      },
    ),
  },
});
