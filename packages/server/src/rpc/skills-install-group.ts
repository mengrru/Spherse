import { parseContract, schemas } from "@spherse/contracts";
import { defineProjectGroup } from "@spherse/rpc/registry";

export const skillsInstallGroup = defineProjectGroup({
  name: "rpc-skills-install",
  inject: ["project"],
  methods: {
    "skills.install": (ctx) => {
      const project = ctx.project;
      return async (params) =>
        parseContract(schemas.skillDefinition, await project.skill.installSkill(params.zipPath));
    },
  },
});
