import type { Component, Context } from "../../cordis.js";
import { createAppendChangelogTool } from "./tools/append-changelog.js";

export const changelogPlugin = {
  name: "changelog",
  inject: ["project"],
  apply(ctx: Context) {
    ctx.on("agent/tools", (_scope, tools) => {
      tools.push(createAppendChangelogTool((entry) => ctx.project.appendChangelog(entry)));
    });
  },
} satisfies Component;
