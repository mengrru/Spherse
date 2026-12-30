import type { Component, Context } from "../../cordis.js";
import { DEEPSEEK_KEY_PROVIDER } from "./client.js";
import {
  DEEPSEEK_TOOLS_DECORATOR_PRIORITY,
  deepseekToolsStreamDecorator,
} from "./decorator.js";
import { FETCH_URL_TOOL_NAME, createFetchUrlTool } from "./tools/fetch-url.js";
import { IMAGE_SEARCH_TOOL_NAME, createImageSearchTool } from "./tools/image-search.js";
import { OCR_DOCUMENT_TOOL_NAME, createOcrDocumentTool } from "./tools/ocr-document.js";
import { WEB_SEARCH_TOOL_NAME, createWebSearchTool } from "./tools/web-search.js";

export { DEEPSEEK_KEY_PROVIDER } from "./client.js";

export const DEEPSEEK_TOOL_NAMES: ReadonlySet<string> = new Set([
  WEB_SEARCH_TOOL_NAME,
  IMAGE_SEARCH_TOOL_NAME,
  FETCH_URL_TOOL_NAME,
  OCR_DOCUMENT_TOOL_NAME,
]);

export const deepseekToolsPlugin = {
  name: "deepseek-tools",
  inject: ["models", "project", "access"],
  apply(ctx: Context) {
    const getApiKey = (): string | undefined => {
      const key = ctx.models.getProviderApiKey(DEEPSEEK_KEY_PROVIDER)?.trim();
      return key ? key : undefined;
    };

    ctx.on("agent/tools", (scope, tools) => {
      const policy = ctx.access.forAgent(scope.profile);
      const fileDeps = {
        projectRoot: ctx.project.rootPath,
        fsPort: ctx.project.fsPort,
        policy,
        getApiKey,
      };
      const built = [
        createWebSearchTool({ getApiKey }),
        createImageSearchTool(fileDeps),
        createFetchUrlTool({ getApiKey }),
        createOcrDocumentTool(fileDeps),
      ];
      tools.push(...built);
    });

    ctx.on("agent/stream-decorators", (scope, list) => {
      if (!scope.profile.tools?.some((name) => DEEPSEEK_TOOL_NAMES.has(name))) return;
      list.push({
        priority: DEEPSEEK_TOOLS_DECORATOR_PRIORITY,
        value: deepseekToolsStreamDecorator(() => getApiKey() !== undefined, DEEPSEEK_TOOL_NAMES),
      });
    });
  },
} satisfies Component;
