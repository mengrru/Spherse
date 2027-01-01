import { getCurrentTools, type Message } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { StreamDecorator } from "../../services/session/events.js";

export const DEEPSEEK_TOOLS_DECORATOR_PRIORITY = 50;

function withoutTools(messages: readonly Message[], hiddenNames: ReadonlySet<string>): Message[] {
  const firstSystemIdx = messages.findIndex((message) => message.role === "system");
  if (firstSystemIdx === -1) return [...messages];

  const tools = getCurrentTools(messages).filter((tool) => !hiddenNames.has(tool.name));
  return messages.map((message, index) => {
    if (message.role !== "system") return message;
    const next: Message = { ...message };
    delete next.toolsAdded;
    delete next.toolsRemoved;
    if (index === firstSystemIdx) {
      next.toolsAdded = tools;
    }
    return next;
  });
}

export function hideToolsWithoutKey(
  base: StreamFn,
  hasApiKey: () => boolean,
  hiddenNames: ReadonlySet<string>,
): StreamFn {
  return (model, context, options) => {
    if (
      hasApiKey() ||
      !getCurrentTools(context.messages).some((tool) => hiddenNames.has(tool.name))
    ) {
      return base(model, context, options);
    }
    const messages = withoutTools(context.messages, hiddenNames);
    return base(model, { ...context, messages }, options);
  };
}

export function deepseekToolsStreamDecorator(
  hasApiKey: () => boolean,
  hiddenNames: ReadonlySet<string>,
): StreamDecorator {
  return (base) => hideToolsWithoutKey(base, hasApiKey, hiddenNames);
}
