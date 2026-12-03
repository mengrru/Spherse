import type { Component, Context } from "../../cordis.js";
import { createAskUserTool } from "./tools/ask-user.js";

export const interactionPlugin = {
  name: "interaction",
  inject: [],
  apply(ctx: Context) {
    ctx.on("agent/tools", (scope, tools) => {
      tools.push(createAskUserTool(scope.ask));
    });
  },
} satisfies Component;
