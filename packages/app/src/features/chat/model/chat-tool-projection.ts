import type {
  AssistantMessage,
  ImageCardDetails,
  ImageSearchCardDetails,
  ImageSearchCardItem,
  Message,
  RenderCardDetails,
  ToolCall as AgentToolCall,
} from "@spherse/core";
import {
  isCommandCardDetails,
  isImageCardDetails,
  isImageCardResultDetails,
  isImageSearchCardResultDetails,
  isRejectedToolDetails,
  isRenderCardDetails,
  isRenderCardResultDetails,
  isTextContent,
  isToolCall,
} from "./agent-event-parse";
import type { ChatAttachment, ChatCard, CommandCard, ToolCallInfo } from "../types";

export function extractUserAttachments(message: unknown): ChatAttachment[] | undefined {
  if (!isObject(message)) return undefined;
  const raw = message._attachments;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const result: ChatAttachment[] = [];
  for (const item of raw) {
    if (!isObject(item)) continue;
    if (
      typeof item.path !== "string" ||
      item.path.length === 0 ||
      typeof item.mimeType !== "string" ||
      item.mimeType.length === 0
    ) {
      continue;
    }
    if (item.type === "image") {
      result.push({
        type: "image",
        path: item.path,
        mimeType: item.mimeType,
        ...(typeof item.width === "number" && Number.isFinite(item.width) ? { width: item.width } : {}),
        ...(typeof item.height === "number" && Number.isFinite(item.height) ? { height: item.height } : {}),
      });
    } else if (item.type === "file") {
      const fallbackName = item.path.split("/").pop() || item.path;
      const name =
        typeof item.name === "string" && item.name.trim().length > 0
          ? item.name.trim()
          : fallbackName;
      result.push({
        type: "file",
        path: item.path,
        mimeType: item.mimeType,
        name,
        ...(typeof item.size === "number" && Number.isFinite(item.size) && item.size > 0
          ? { size: item.size }
          : {}),
      });
    }
  }
  return result.length > 0 ? result : undefined;
}

export function extractMessageText(content: Message["content"]): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter(isTextContent).map((item) => item.text).join("");
}

export function extractToolCalls(
  message: AssistantMessage,
): ToolCallInfo[] | undefined {
  if (!Array.isArray(message.content)) return undefined;
  const toolCalls = message.content.filter(isToolCall);
  return toolCalls.length > 0
    ? toolCalls.map((toolCall) => ({
        toolCallId: toolCall.id,
        toolName: toolCall.name,
        args: toolCall.arguments ?? {},
        status: "running",
      }))
    : undefined;
}

export function extractCardFromPartial(
  toolName: string,
  partialResult: unknown,
): ChatCard | undefined {
  if (!isObject(partialResult)) return undefined;
  const details = partialResult.details;
  if (toolName === "render_card" && isRenderCardDetails(details)) {
    return details;
  }
  if (toolName === "generate_image" && isImageCardDetails(details)) {
    return details;
  }
  if (toolName === "run_command" && isCommandCardDetails(details)) {
    return commandCardFromDetails(details);
  }
  return undefined;
}

export function buildCardFromToolResult(
  toolName: string,
  toolCall: AgentToolCall,
  details: unknown,
): ChatCard | undefined {
  if (toolName === "render_card" && isRenderCardResultDetails(details)) {
    const card: RenderCardDetails = {
      type: "html",
      html:
        details.html ??
        (details.file_path
          ? undefined
          : getStringArg(toolCall.arguments, "content")),
      file_path: details.file_path,
      title: details.title,
      width: details.width,
      height: details.height ?? 400,
      max_width: details.max_width ?? 800,
      max_height: details.max_height ?? 600,
    };
    return card;
  }
  if (toolName === "generate_image" && (isImageCardResultDetails(details) || isImageCardDetails(details))) {
    const card: ImageCardDetails = {
      type: "image",
      status: details.status ?? "done",
      path: details.path,
      prompt: details.prompt ?? "",
      model: details.model,
      mimeType: details.mimeType,
      errorMessage: details.errorMessage,
      ...(details.errorCode !== undefined ? { errorCode: details.errorCode } : {}),
      ...(details.errorParams !== undefined ? { errorParams: details.errorParams } : {}),
    };
    return card;
  }
  if (toolName === "image_search" && isImageSearchCardResultDetails(details)) {
    const items = sanitizeImageSearchItems(details.items);
    if (items.length === 0) return undefined;
    const card: ImageSearchCardDetails = {
      type: "image_search",
      mode: details.mode,
      ...(typeof details.query === "string" && details.query ? { query: details.query } : {}),
      ...(typeof details.imagePath === "string" && details.imagePath ? { imagePath: details.imagePath } : {}),
      items,
    };
    return card;
  }
  if (toolName === "run_command") {
    if (isRejectedToolDetails(details)) {
      return {
        type: "command",
        status: "error",
        rejected: true,
        command: getStringArg(toolCall.arguments, "command") ?? "",
        stdout: "",
        stderr: "",
      };
    }
    if (isCommandCardDetails(details)) {
      return {
        ...commandCardFromDetails(details),
        status: details.status === "error" ? "error" : "completed",
      };
    }
  }
  if (toolName === "ask_user" && isObject(details) && details.cardType === "question") {
    const question = typeof details.question === "string" ? details.question : "";
    const rawOptions = Array.isArray(details.options)
      ? details.options.filter((o): o is string => typeof o === "string")
      : [];
    const options = rawOptions.length > 0 ? rawOptions : undefined;
    if (typeof details.answer === "string") {
      return {
        type: "question",
        status: "answered",
        question,
        options,
        answer: details.answer,
      };
    }
    if (details.timedOut === true) {
      return {
        type: "question",
        status: "timeout",
        question,
        options,
      };
    }
  }
  return undefined;
}

function commandCardFromDetails(
  details: Record<string, unknown>,
): CommandCard {
  const status = details.status === "error" ? "error" : "running";
  return {
    type: "command",
    status,
    command: typeof details.command === "string" ? details.command : "",
    cwd: typeof details.cwd === "string" ? details.cwd : undefined,
    stdout: typeof details.stdout === "string" ? details.stdout : "",
    stderr: typeof details.stderr === "string" ? details.stderr : "",
    exitCode:
      typeof details.exitCode === "number" ? details.exitCode : undefined,
    durationMs:
      typeof details.durationMs === "number" ? details.durationMs : undefined,
    timedOut: details.timedOut === true ? true : undefined,
    aborted: details.aborted === true ? true : undefined,
  };
}

function getStringArg(args: unknown, key: string): string | undefined {
  if (!isObject(args)) return undefined;
  const value = args[key];
  return typeof value === "string" ? value : undefined;
}

function safeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function sanitizeImageSearchItems(rawItems: readonly unknown[]): ImageSearchCardItem[] {
  const result: ImageSearchCardItem[] = [];
  for (const raw of rawItems) {
    if (!isObject(raw)) continue;
    const thumbnailUrl = safeHttpUrl(raw.thumbnailUrl);
    const imageUrl = safeHttpUrl(raw.imageUrl);
    const originUrl = safeHttpUrl(raw.originUrl);
    if (!thumbnailUrl && !imageUrl && !originUrl) continue;
    const pageUrl = safeHttpUrl(raw.pageUrl) ?? "";
    const title = typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : "Image";
    result.push({
      title,
      pageUrl,
      ...(imageUrl ? { imageUrl } : {}),
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      ...(originUrl ? { originUrl } : {}),
      ...(typeof raw.imageAlt === "string" && raw.imageAlt ? { imageAlt: raw.imageAlt } : {}),
      ...(typeof raw.snippet === "string" && raw.snippet ? { snippet: raw.snippet } : {}),
      ...(typeof raw.siteName === "string" && raw.siteName ? { siteName: raw.siteName } : {}),
    });
  }
  return result;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
