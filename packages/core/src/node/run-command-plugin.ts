import type { Component, Context } from "../cordis.js";
import { withApproval } from "../services/session/with-approval.js";
import { createRunCommandTool } from "./run-command/tool.js";

export const runCommandPlugin = {
  name: "run-command",
  inject: ["project"],
  apply(ctx: Context) {
    ctx.on("agent/tools", (scope, tools) => {
      tools.push(withApproval(createRunCommandTool(ctx.project.rootPath), scope.approval));
    });
  },
} satisfies Component;
