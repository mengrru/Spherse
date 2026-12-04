import { Type } from "@sinclair/typebox";
import { parseContract, schemas } from "@spherse/contracts";
import { defineProjectGroup, method } from "../registry/index.js";

export const skillsGroup = defineProjectGroup({
  name: "rpc-skills",
  inject: ["project"],
  methods: {
    "skills.create": method(
      Type.Object(
        {
          projectId: Type.String(),
          name: Type.String(),
          description: Type.String(),
          instructions: Type.String(),
        },
        { additionalProperties: false },
      ),
      (ctx) => {
        const project = ctx.project;
        return async (params) =>
          parseContract(
            schemas.skillDefinition,
            await project.skill.createSkill(params.name, params.description, params.instructions),
          );
      },
    ),
    "skills.list": method(
      Type.Object({ projectId: Type.String() }, { additionalProperties: false }),
      (ctx) => {
        const project = ctx.project;
        return async () =>
          parseContract(
            schemas.skillListResponse,
            (await project.skill.list()).map(({ instructions: _instructions, ...summary }) => summary),
          );
      },
    ),
  },
});
