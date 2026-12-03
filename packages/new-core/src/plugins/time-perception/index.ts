import type { Component, Context } from "../../cordis.js";
import {
  injectTimePrefix,
  isActiveTimePerception,
  wrapWithTimePerception,
} from "./time-perception.js";

export const TIME_PERCEPTION_BLOCK_PRIORITY = 200;
export const TIME_PERCEPTION_DECORATOR_PRIORITY = 100;

const BLOCK_TEXT =
  "time-perception: enabled\n" +
  "Do not output <time> tags in your replies; they are metadata for your awareness only.";

export const timePerceptionPlugin = {
  name: "time-perception",
  inject: [],
  apply(ctx: Context) {
    ctx.on("agent/stream-decorators", (scope, list) => {
      const config = scope.profile.timePerception;
      if (!isActiveTimePerception(config)) return;
      list.push({ priority: TIME_PERCEPTION_DECORATOR_PRIORITY, value: (base) => wrapWithTimePerception(base, config) });
    });
    ctx.on("agent/preview-transforms", (scope, list) => {
      const config = scope.profile.timePerception;
      if (!isActiveTimePerception(config)) return;
      list.push({ priority: TIME_PERCEPTION_DECORATOR_PRIORITY, value: (messages) => injectTimePrefix(messages, config) });
    });
    ctx.on("agent/context-blocks", (scope, blocks) => {
      if (!isActiveTimePerception(scope.profile.timePerception)) return;
      blocks.push({ kind: "time-perception", priority: TIME_PERCEPTION_BLOCK_PRIORITY, render: () => BLOCK_TEXT });
    });
  },
} satisfies Component;
