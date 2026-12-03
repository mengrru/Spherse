import type { Component, Context } from "../../cordis.js";
import { WEB_SEARCH_TOOL_NAME, createWebSearchTool } from "./tools/web-search.js";
import { WEB_SEARCH_DECORATOR_PRIORITY, webSearchStreamDecorator } from "./decorator.js";

export const WEB_SEARCH_KEY_PROVIDER = "deepseek";

export const webSearchPlugin = {
  name: "web-search",
  inject: ["models"],
  apply(ctx: Context) {
    const getApiKey = (): string | undefined => {
      const key = ctx.models.getProviderApiKey(WEB_SEARCH_KEY_PROVIDER)?.trim();
      return key ? key : undefined;
    };
    ctx.on("agent/tools", (_scope, tools) => {
      tools.push(createWebSearchTool({ getApiKey }));
    });
    ctx.on("agent/stream-decorators", (scope, list) => {
      if (!scope.profile.tools?.includes(WEB_SEARCH_TOOL_NAME)) return;
      list.push({
        priority: WEB_SEARCH_DECORATOR_PRIORITY,
        value: webSearchStreamDecorator(() => getApiKey() !== undefined),
      });
    });
  },
} satisfies Component;
