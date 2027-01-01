import type {
  AgentMessage,
  AssistantMessage,
  ImageCardDetails,
  ImageCardResultDetails,
  ImageSearchCardResultDetails,
  RenderCardDetails,
  RenderCardResultDetails,
  TextContent,
  ToolCall,
  ToolResultMessage,
  UserMessage,
} from "@spherse/core";
import type { ChatServerEvent } from "@spherse/contracts";

export type AgentEvent = Exclude<
  ChatServerEvent,
  { type: "session_ready" | "replay_events" | "replay_done" }
>;

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null;
}

export function isTextContent(x: unknown): x is TextContent {
  return isObject(x) && x.type === "text" && typeof x.text === "string";
}

export function isToolCall(x: unknown): x is ToolCall {
  return (
    isObject(x) &&
    x.type === "toolCall" &&
    typeof x.id === "string" &&
    typeof x.name === "string"
  );
}

export function isUserMessage(x: unknown): x is UserMessage {
  return isObject(x) && x.role === "user";
}

export function isAssistantMessage(x: unknown): x is AssistantMessage {
  return isObject(x) && x.role === "assistant";
}

export function isToolResultMessage(x: unknown): x is ToolResultMessage {
  return isObject(x) && x.role === "toolResult";
}

export function isAgentMessage(x: unknown): x is AgentMessage {
  return isUserMessage(x) || isAssistantMessage(x) || isToolResultMessage(x);
}

export function isRenderCardDetails(x: unknown): x is RenderCardDetails {
  return isObject(x) && x.type === "html";
}

export function isRenderCardResultDetails(x: unknown): x is RenderCardResultDetails {
  return isObject(x) && x.cardType === "html";
}

export function isImageCardDetails(x: unknown): x is ImageCardDetails {
  return (
    isObject(x) &&
    x.type === "image" &&
    (x.status === "generating" || x.status === "done" || x.status === "error") &&
    typeof x.prompt === "string"
  );
}

export function isImageCardResultDetails(x: unknown): x is ImageCardResultDetails {
  return (
    isObject(x) &&
    x.cardType === "image" &&
    (x.status === "generating" || x.status === "done" || x.status === "error")
  );
}

export function isImageSearchCardResultDetails(x: unknown): x is ImageSearchCardResultDetails {
  return (
    isObject(x) &&
    x.cardType === "image_search" &&
    (x.mode === "text" || x.mode === "image") &&
    Array.isArray(x.items)
  );
}

export function isCommandCardDetails(x: unknown): x is Record<string, unknown> {
  return isObject(x) && x.cardType === "command";
}

export function isRejectedToolDetails(x: unknown): boolean {
  return isObject(x) && x.rejected === true;
}
