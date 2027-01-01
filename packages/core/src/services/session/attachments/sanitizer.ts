import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { TextContent, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import {
  sanitizeAttachmentEvent,
  stripUserAttachments,
  type Attachment,
  type UserMessageWithAttachments,
} from "./index.js";

export interface AttachmentSanitizer {
  transform(event: AgentEvent): AgentEvent;
  hydrateToolResult(message: AgentMessage): AgentMessage;
  finalize(messages: AgentMessage[]): {
    messages: AgentMessage[];
    pair: { full: AgentMessage; stripped: AgentMessage } | null;
  };
}

export interface AttachmentSanitizerPair {
  readonly full: UserMessage;
  readonly stripped: UserMessageWithAttachments;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function hasImageBlock(content: unknown): content is ReadonlyArray<{ type: string; mimeType?: unknown; text?: unknown }> {
  return (
    Array.isArray(content) &&
    content.some((block) => isObject(block) && block.type === "image")
  );
}

function buildImagePlaceholder(toolName: string | undefined, mimeType: unknown): string {
  if (toolName === "read_file") {
    return "[Image pixels omitted from history. Call `read_file` again if you need to inspect the image.]";
  }
  const safeMime = typeof mimeType === "string" && mimeType.trim().length > 0 ? mimeType.trim() : "image";
  return `[Image pixels omitted from history (${safeMime}).]`;
}

function stripImageBlocksFromContent(
  content: ReadonlyArray<unknown>,
  toolName: string | undefined,
): Array<unknown> {
  const out: Array<unknown> = [];
  for (let i = 0; i < content.length; i++) {
    const block = content[i];
    if (isObject(block) && block.type === "image") {
      const placeholder = buildImagePlaceholder(toolName, block.mimeType);
      const prev = out[out.length - 1];
      const next = content[i + 1];
      const needsLeadingNewline =
        isObject(prev) &&
        prev.type === "text" &&
        typeof prev.text === "string" &&
        prev.text.length > 0 &&
        !/\s$/.test(prev.text);
      const needsTrailingNewline =
        isObject(next) &&
        next.type === "text" &&
        typeof next.text === "string" &&
        next.text.length > 0 &&
        !/^\s/.test(next.text);
      const textBlock: TextContent = {
        type: "text",
        text: `${needsLeadingNewline ? "\n" : ""}${placeholder}${needsTrailingNewline ? "\n" : ""}`,
      };
      out.push(textBlock);
    } else {
      out.push(block);
    }
  }
  return out;
}

function stripToolPayload(payload: unknown, toolName: string | undefined): unknown {
  if (!isObject(payload) || !hasImageBlock(payload.content)) return payload;
  return {
    ...payload,
    content: stripImageBlocksFromContent(payload.content, toolName),
  };
}

function stripToolResultMessage(message: ToolResultMessage): ToolResultMessage | null {
  if (!hasImageBlock(message.content)) return null;
  return {
    ...message,
    content: stripImageBlocksFromContent(message.content, message.toolName) as ToolResultMessage["content"],
  };
}

export function createAttachmentSanitizer(
  attachments: ReadonlyArray<Attachment> = [],
  initialPair?: AttachmentSanitizerPair,
): AttachmentSanitizer {
  let fullUserMsg: UserMessage | undefined = initialPair?.full;
  let strippedMsg: UserMessageWithAttachments | undefined = initialPair?.stripped;
  const fullToStrippedTool = new Map<AgentMessage, AgentMessage>();
  const strippedToFullTool = new Map<AgentMessage, AgentMessage>();

  const sanitizeToolMessage = (message: AgentMessage): AgentMessage => {
    const cached = fullToStrippedTool.get(message);
    if (cached) return cached;
    if ((message as { role?: unknown }).role !== "toolResult") return message;
    const stripped = stripToolResultMessage(message as ToolResultMessage);
    if (!stripped) return message;
    fullToStrippedTool.set(message, stripped);
    strippedToFullTool.set(stripped, message);
    return stripped;
  };

  const sanitizeAnyMessage = (message: AgentMessage): AgentMessage => {
    if (fullUserMsg && strippedMsg && message === fullUserMsg) {
      return strippedMsg;
    }
    return sanitizeToolMessage(message);
  };

  return {
    transform(event) {
      let next = event;
      if (
        attachments.length > 0 &&
        !fullUserMsg &&
        next.type === "message_start" &&
        (next.message as UserMessage).role === "user"
      ) {
        fullUserMsg = next.message as UserMessage;
        strippedMsg = stripUserAttachments(fullUserMsg, attachments);
      }
      if (fullUserMsg && strippedMsg && next.type !== "agent_end") {
        next = sanitizeAttachmentEvent(next, fullUserMsg, strippedMsg);
      }

      switch (next.type) {
        case "tool_execution_update": {
          const strippedPartial = stripToolPayload(next.partialResult, next.toolName);
          return strippedPartial === next.partialResult
            ? next
            : { ...next, partialResult: strippedPartial };
        }
        case "tool_execution_end": {
          const strippedResult = stripToolPayload(next.result, next.toolName);
          return strippedResult === next.result ? next : { ...next, result: strippedResult };
        }
        case "message_start":
        case "message_update":
        case "message_end": {
          const sanitized = sanitizeToolMessage(next.message);
          return sanitized === next.message ? next : { ...next, message: sanitized };
        }
        case "turn_end": {
          const sanitizedMessage = sanitizeToolMessage(next.message);
          let resultsChanged = false;
          const sanitizedResults = Array.isArray(next.toolResults)
            ? next.toolResults.map((tr) => {
                const s = sanitizeToolMessage(tr) as ToolResultMessage;
                if (s !== tr) resultsChanged = true;
                return s;
              })
            : next.toolResults;
          if (sanitizedMessage === next.message && !resultsChanged) return next;
          return { ...next, message: sanitizedMessage, toolResults: sanitizedResults };
        }
        case "agent_end": {
          let changed = false;
          const mapped = next.messages.map((m) => {
            const s = sanitizeAnyMessage(m);
            if (s !== m) changed = true;
            return s;
          });
          return changed ? { ...next, messages: mapped } : next;
        }
        default:
          return next;
      }
    },
    hydrateToolResult(message) {
      return strippedToFullTool.get(message) ?? message;
    },
    finalize(messages) {
      let changed = false;
      const mapped = messages.map((m) => {
        const s = sanitizeAnyMessage(m);
        if (s !== m) changed = true;
        return s;
      });
      fullToStrippedTool.clear();
      strippedToFullTool.clear();
      return {
        messages: changed ? mapped : messages,
        pair:
          fullUserMsg && strippedMsg
            ? { full: fullUserMsg as AgentMessage, stripped: strippedMsg as AgentMessage }
            : null,
      };
    },
  };
}
