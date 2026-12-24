import type { Message } from "@earendil-works/pi-ai";
import { isDigestMessage } from "./digest.js";

export const IMAGE_TOKEN_ESTIMATE = 1200;
export const FALLBACK_CONTEXT_WINDOW = 32_768;
export const PRE_TURN_COMPACT_RATIO = 0.85;

export interface ToolSchemaLike {
  readonly name: string;
  readonly description?: string;
  readonly parameters?: unknown;
}

export interface SequencedMessageEntry {
  readonly seq: number;
  readonly message: unknown;
}

interface ContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  content?: string;
  name?: string;
  arguments?: unknown;
  data?: unknown;
}

interface UsageCandidate {
  role?: string;
  stopReason?: string;
  usage?: { totalTokens?: unknown };
}

const toolSchemaTokenCache = new WeakMap<readonly ToolSchemaLike[], number>();

function estimateString(input: string): number {
  if (input.length === 0) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of input) {
    const code = ch.codePointAt(0);
    if (code === undefined) {
      other += 1;
      continue;
    }
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.ceil(cjk / 1.5 + other / 4);
}

function extractTextFromBlock(block: ContentBlock): string {
  switch (block.type) {
    case "text":
      return typeof block.text === "string" ? block.text : "";
    case "thinking":
      if (typeof block.text === "string") return block.text;
      if (typeof block.thinking === "string") return block.thinking;
      if (typeof block.content === "string") return block.content;
      return "";
    case "toolCall": {
      const name = typeof block.name === "string" ? block.name : "";
      try {
        return name + JSON.stringify(block.arguments ?? {});
      } catch {
        return name;
      }
    }
    default:
      return "";
  }
}

function isActiveImageBlock(block: ContentBlock): boolean {
  return block.type === "image" && typeof block.data === "string" && block.data.length > 0;
}

function extractMessageStats(message: Message): { text: string; activeImages: number } {
  if (typeof message.content === "string") {
    return { text: message.content, activeImages: 0 };
  }
  if (Array.isArray(message.content)) {
    let text = "";
    let activeImages = 0;
    for (const raw of message.content) {
      const block = raw as ContentBlock;
      if (isActiveImageBlock(block)) {
        activeImages += 1;
      } else {
        text += extractTextFromBlock(block);
      }
    }
    return { text, activeImages };
  }
  return { text: "", activeImages: 0 };
}

function readValidUsageTotalTokens(raw: unknown): number | null {
  const msg = raw as UsageCandidate | null | undefined;
  if (!msg || msg.role !== "assistant") return null;
  if (msg.stopReason === "error" || msg.stopReason === "aborted") return null;
  const total = msg.usage?.totalTokens;
  if (typeof total !== "number" || !Number.isFinite(total) || total <= 0) return null;
  return total;
}

function withoutSystemMessages(messages: readonly unknown[]): unknown[] {
  return messages.filter((msg) => (msg as { role?: unknown } | null | undefined)?.role !== "system");
}

export function estimateTokens(input: string | readonly Message[]): number {
  if (typeof input === "string") {
    return estimateString(input);
  }
  let combined = "";
  let activeImages = 0;
  for (const message of input) {
    const stats = extractMessageStats(message);
    combined += stats.text;
    activeImages += stats.activeImages;
  }
  return estimateString(combined) + activeImages * IMAGE_TOKEN_ESTIMATE;
}

export function estimateToolsTokens(tools?: readonly ToolSchemaLike[]): number {
  if (!tools || tools.length === 0) return 0;
  const cached = toolSchemaTokenCache.get(tools);
  if (cached !== undefined) return cached;
  let total = 0;
  for (const tool of tools) {
    const payload = {
      name: tool.name,
      description: tool.description ?? "",
      parameters: tool.parameters,
    };
    try {
      total += estimateString(JSON.stringify(payload));
    } catch {
      total += estimateString(`${tool.name} ${tool.description ?? ""}`);
    }
  }
  toolSchemaTokenCache.set(tools, total);
  return total;
}

export function findLastValidUsage(
  messages: readonly unknown[],
): { totalTokens: number; index: number } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const totalTokens = readValidUsageTotalTokens(messages[i]);
    if (totalTokens !== null) {
      return { totalTokens, index: i };
    }
  }
  return null;
}

export function extractLastUsageTotalTokens(messages: readonly unknown[]): number | null {
  return findLastValidUsage(messages)?.totalTokens ?? null;
}

export function readCurrentTokens(
  messages: readonly unknown[],
  systemPrompt: string,
  tools?: readonly ToolSchemaLike[],
): number {
  const nonSystem = withoutSystemMessages(messages);
  const lastUsage = findLastValidUsage(nonSystem);
  if (lastUsage !== null) {
    const trailing = nonSystem.slice(lastUsage.index + 1) as Message[];
    return lastUsage.totalTokens + estimateTokens(trailing);
  }
  return (
    estimateTokens(systemPrompt) +
    estimateToolsTokens(tools) +
    estimateTokens(nonSystem as Message[])
  );
}

export function readCurrentTokensFromEntries(
  entries: readonly SequencedMessageEntry[],
  liveMessages: readonly unknown[],
  systemPrompt: string,
  tools?: readonly ToolSchemaLike[],
): number {
  const nonSystemLive = withoutSystemMessages(liveMessages);
  const minValidSeq =
    entries.length > 0 && isDigestMessage(entries[0].message as Message) ? entries[0].seq : -1;

  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.seq <= minValidSeq) continue;
    const totalTokens = readValidUsageTotalTokens(entry.message);
    if (totalTokens === null) continue;

    let liveIndex = -1;
    for (let j = nonSystemLive.length - 1; j >= 0; j--) {
      if (nonSystemLive[j] === entry.message) {
        liveIndex = j;
        break;
      }
    }
    if (liveIndex >= 0) {
      return totalTokens + estimateTokens(nonSystemLive.slice(liveIndex + 1) as Message[]);
    }
    const trailingEntries = entries.slice(i + 1).map((e) => e.message) as Message[];
    return totalTokens + estimateTokens(trailingEntries);
  }

  return (
    estimateTokens(systemPrompt) +
    estimateToolsTokens(tools) +
    estimateTokens(nonSystemLive as Message[])
  );
}
