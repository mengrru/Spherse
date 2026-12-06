import { Type } from "@sinclair/typebox";
import { parseContract, schemas } from "@spherse/contracts";
import { defineProjectGroup, method } from "@spherse/rpc/registry";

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
  },
});
