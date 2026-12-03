import type { Component, Context } from "../../cordis.js";
import { createManageProjectConfigTool } from "./tools/manage-project-config.js";

export const projectConfigPlugin = {
  name: "project-config",
  inject: ["project"],
  apply(ctx: Context) {
    ctx.on("agent/tools", (_scope, tools) => {
      tools.push(createManageProjectConfigTool(ctx.project));
    });
  },
} satisfies Component;
