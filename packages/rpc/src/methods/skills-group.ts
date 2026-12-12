import { parseContract, schemas } from "@spherse/contracts";
import { defineProjectGroup } from "../registry/index.js";

export const skillsGroup = defineProjectGroup({
  name: "rpc-skills",
  inject: ["project"],
  methods: {
    "skills.create": (ctx) => {
      const project = ctx.project;
      return async (params) =>
        parseContract(
          schemas.skillDefinition,
          await project.skill.createSkill(params.name, params.description, params.instructions),
        );
    },
    "skills.list": (ctx) => {
      const project = ctx.project;
      return async () =>
        parseContract(
          schemas.skillListResponse,
          (await project.skill.list()).map(({ instructions: _instructions, ...summary }) => summary),
        );
    },
  },
});
