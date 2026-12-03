import { getCurrentTools, type Message } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { StreamDecorator } from "../../services/session/events.js";
import { WEB_SEARCH_TOOL_NAME } from "./tools/web-search.js";

export const WEB_SEARCH_DECORATOR_PRIORITY = 50;

function withoutTool(messages: readonly Message[], name: string): Message[] {
  const tools = getCurrentTools(messages).filter((tool) => tool.name !== name);
  return messages.map((message) => {
    if (message.role !== "system") return message;
    const next: Message = { ...message };
    delete next.toolsAdded;
    delete next.toolsRemoved;
    if (messages[0] === message) {
      next.toolsAdded = tools;
    }
    return next;
  });
}

export function hideWebSearchWithoutKey(base: StreamFn, hasApiKey: () => boolean): StreamFn {
  return (model, context, options) => {
    if (hasApiKey() || !getCurrentTools(context.messages).some((tool) => tool.name === WEB_SEARCH_TOOL_NAME)) {
      return base(model, context, options);
    }
    const messages = withoutTool(context.messages, WEB_SEARCH_TOOL_NAME);
    return base(model, { ...context, messages }, options);
  };
}

export function webSearchStreamDecorator(hasApiKey: () => boolean): StreamDecorator {
  return (base) => hideWebSearchWithoutKey(base, hasApiKey);
}
