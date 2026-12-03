import type { Component, Context } from "../../cordis.js";
import { createRenderCardTool } from "./tools/render-card.js";

export const renderPlugin = {
  name: "render",
  inject: ["project", "access"],
  apply(ctx: Context) {
    ctx.on("agent/tools", (scope, tools) => {
      tools.push(
        createRenderCardTool({
          projectRoot: ctx.project.rootPath,
          fsPort: ctx.project.fsPort,
          policy: ctx.access.forAgent(scope.profile),
        }),
      );
    });
  },
} satisfies Component;
