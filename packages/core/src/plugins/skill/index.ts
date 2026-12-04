import type { Component, Context } from "../../cordis.js";
import type { SkillStore } from "../../store/skill.js";
import { buildSkillCatalogBlock } from "./skill-catalog.js";
import { createLoadSkillTool } from "./tools/load-skill.js";

export const skillPlugin = {
  name: "skill",
  inject: ["project", "agents"],
  apply(ctx: Context) {
    const skillStores = (scope: { readonly agentId: string }): [SkillStore, SkillStore | undefined] => [
      ctx.project.skill,
      ctx.agents.get(scope.agentId)?.skills,
    ];
    ctx.on("agent/tools", (scope, tools) => {
      tools.push(createLoadSkillTool(...skillStores(scope)));
    });
    ctx.on("agent/context-blocks", async (scope, blocks) => {
      const block = await buildSkillCatalogBlock(...skillStores(scope));
      if (block) blocks.push(block);
    });
  },
} satisfies Component;
