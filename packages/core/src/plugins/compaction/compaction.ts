import type {
  Message,
  UserMessage,
  AssistantMessage,
  ToolResultMessage,
  ToolCall,
} from "@earendil-works/pi-ai";
import { isDigestMessage } from "../../utils/digest.js";
import { estimateTokens } from "../../utils/token-estimate.js";

const MAX_MESSAGE_CHARS = 500;
const TRUNCATE_MARKER = "…";
const DEFAULT_THRESHOLD_RATIO = 0.75;
export const DEFAULT_HARD_LIMIT_RATIO = 0.9;
const DEFAULT_TARGET_TAIL_RATIO = 0.3;
const DEFAULT_KEEP_RECENT_PROMPTS = 20;
const DEFAULT_MAX_TURNS = 40;

export interface AtomicRange {
  readonly start: number;
  readonly end: number;
}

export interface CompactionOptions {
  currentTokens: number;
  contextWindow: number;
  keepRecentPrompts?: number;
  maxTurns?: number;
  thresholdRatio?: number;
  hardLimitRatio?: number;
  targetTailRatio?: number;
  fixedOverheadTokens?: number;
  force?: boolean;
}

export interface CompactionPlan {
  shouldCompact: boolean;
  anchorIndex: number;
  tail: Message[];
}

interface AtomicUnit {
  readonly start: number;
  readonly end: number;
  readonly role: "user" | "assistant" | "toolResult";
  readonly isDigest: boolean;
  readonly tokens: number;
}

function noCompaction(messages: Message[]): CompactionPlan {
  return { shouldCompact: false, anchorIndex: -1, tail: messages };
}

function sanitizeDigestLabel(input: string): string {
  let out = "";
  for (const ch of input) {
    const code = ch.codePointAt(0)!;
    if (code < 0x20 || code === 0x7f) continue;
    if ((code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)) continue;
    if (ch === "[" || ch === "]") continue;
    out += ch;
  }
  return out.replace(/\s+/g, " ").trim();
}

function extractUserAttachmentsSummary(message: UserMessage): string {
  const raw = (message as UserMessage & { _attachments?: unknown })._attachments;
  if (!Array.isArray(raw) || raw.length === 0) return "";
  const parts: string[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as { type?: unknown; path?: unknown; name?: unknown };
    if (typeof rec.path !== "string" || !rec.path) continue;
    const safePath = sanitizeDigestLabel(rec.path);
    if (!safePath) continue;
    if (rec.type === "file") {
      const safeName = typeof rec.name === "string" ? sanitizeDigestLabel(rec.name) : "";
      parts.push(
        safeName && safeName !== safePath
          ? `[Attached file: ${safePath} (${safeName})]`
          : `[Attached file: ${safePath}]`,
      );
    } else {
      parts.push(`[Attached image: ${safePath}]`);
    }
  }
  return parts.join(" ");
}

function extractUserText(message: UserMessage): string {
  const text =
    typeof message.content === "string"
      ? message.content
      : message.content
          .filter((block) => block.type === "text")
          .map((block) => block.text)
          .join("");
  const attSummary = extractUserAttachmentsSummary(message);
  if (!attSummary) return text;
  return text.trim() ? `${text} ${attSummary}` : attSummary;
}

function truncate(text: string): string {
  if (text.length <= MAX_MESSAGE_CHARS) return text;
  return text.slice(0, MAX_MESSAGE_CHARS) + TRUNCATE_MARKER;
}

export function generateDigest(messages: Message[]): string {
  const lines: string[] = [];

  for (const message of messages) {
    if (message.role === "user") {
      const text = extractUserText(message);
      lines.push(`[user]: ${truncate(text)}`);
    } else if (message.role === "assistant") {
      const textParts: string[] = [];
      const toolNames: string[] = [];
      for (const block of message.content) {
        if (block.type === "text" && typeof block.text === "string") {
          textParts.push(block.text);
        } else if (block.type === "toolCall") {
          toolNames.push((block as ToolCall).name);
        }
      }
      const textPart = textParts.join("");
      const toolPart = toolNames.map((name) => `[called ${name}]`).join(" ");
      const body = `${textPart}${toolPart ? ` ${toolPart}` : ""}`.trim();
      lines.push(`[assistant]: ${truncate(body)}`);
    }
  }

  return lines.join("\n");
}

export function groupAtomicRanges(messages: readonly Message[]): AtomicRange[] {
  const ranges: AtomicRange[] = [];
  let i = 0;
  while (i < messages.length) {
    if (messages[i].role === "assistant") {
      let end = i;
      while (end + 1 < messages.length && messages[end + 1].role === "toolResult") {
        end += 1;
      }
      ranges.push({ start: i, end });
      i = end + 1;
    } else {
      ranges.push({ start: i, end: i });
      i += 1;
    }
  }
  return ranges;
}

function partitionAtomicUnits(messages: readonly Message[]): AtomicUnit[] {
  return groupAtomicRanges(messages).map(({ start, end }) => {
    const msg = messages[start];
    if (msg.role === "assistant") {
      return {
        start,
        end,
        role: "assistant",
        isDigest: false,
        tokens: estimateTokens(messages.slice(start, end + 1)),
      };
    }
    return {
      start,
      end,
      role: msg.role === "user" ? "user" : "toolResult",
      isDigest: msg.role === "user" && isDigestMessage(msg),
      tokens: estimateTokens([msg]),
    };
  });
}

function findPromptSplit(
  messages: readonly Message[],
  keepCount: number,
): number {
  let count = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user" && !isDigestMessage(messages[i])) {
      count++;
      if (count === keepCount) return i;
    }
  }
  return -1;
}

function findTurnSplit(
  units: readonly AtomicUnit[],
  maxTurns: number,
): number {
  let assistantCount = 0;
  for (let u = units.length - 1; u >= 0; u--) {
    if (units[u].role === "assistant") {
      assistantCount++;
      if (assistantCount > maxTurns) {
        for (let k = u + 1; k < units.length; k++) {
          if (units[k].role === "user") return units[k].start;
        }
        return u + 1 < units.length ? units[u + 1].start : units[units.length - 1].end + 1;
      }
    }
  }
  return -1;
}

function findPressureSplit(
  messages: readonly Message[],
  units: readonly AtomicUnit[],
  options: {
    readonly contextWindow: number;
    readonly targetTailRatio: number;
    readonly fixedOverheadTokens: number;
    readonly force: boolean;
    readonly hasLeadingDigest: boolean;
  },
): number {
  const minKeptUnitIdx = options.hasLeadingDigest ? 2 : 1;
  const nonDigestUnits = options.hasLeadingDigest ? units.slice(1) : units;
  const totalNonDigestTokens = nonDigestUnits.reduce((sum, u) => sum + u.tokens, 0);

  const availableBudget = Math.max(0, options.contextWindow - options.fixedOverheadTokens);
  const ratioBudget = Math.floor(options.contextWindow * Math.max(0, options.targetTailRatio));
  const availableTailBudget = Math.floor(availableBudget * 0.5);
  let tailBudget = Math.min(ratioBudget, availableTailBudget);

  if (totalNonDigestTokens > 0 && tailBudget >= totalNonDigestTokens) {
    const shrinkFactor = options.targetTailRatio <= 0 ? 0 : Math.min(0.5, options.targetTailRatio);
    tailBudget = Math.floor(totalNonDigestTokens * shrinkFactor);
  }

  let acc = 0;
  let keptUnitStart = units.length;
  for (let u = units.length - 1; u >= minKeptUnitIdx; u--) {
    const unit = units[u];
    if (tailBudget > 0 && acc + unit.tokens <= tailBudget) {
      acc += unit.tokens;
      keptUnitStart = u;
    } else {
      break;
    }
  }

  if (keptUnitStart < units.length) {
    return units[keptUnitStart].start;
  }

  const lastUnit = units[units.length - 1];
  if (lastUnit.role === "user") {
    return units.length - 1 >= minKeptUnitIdx ? lastUnit.start : -1;
  }

  if (options.force) {
    return messages.length;
  }

  if (units.length - 1 >= minKeptUnitIdx) {
    return lastUnit.start;
  }

  return messages.length;
}

export function planCompaction(
  messages: Message[],
  options: CompactionOptions,
): CompactionPlan {
  const thresholdRatio = options.thresholdRatio ?? DEFAULT_THRESHOLD_RATIO;
  const hardLimitRatio = options.hardLimitRatio ?? DEFAULT_HARD_LIMIT_RATIO;
  const targetTailRatio = options.targetTailRatio ?? DEFAULT_TARGET_TAIL_RATIO;
  const keepRecentPrompts = options.keepRecentPrompts ?? DEFAULT_KEEP_RECENT_PROMPTS;
  const maxTurns = options.maxTurns ?? DEFAULT_MAX_TURNS;
  const force = options.force === true;

  if (messages.length === 0) return noCompaction(messages);

  const shouldCompact = force || options.currentTokens > options.contextWindow * thresholdRatio;
  if (!shouldCompact) return noCompaction(messages);

  const units = partitionAtomicUnits(messages);
  const hasLeadingDigest = units[0].isDigest;
  const nonDigestUnits = hasLeadingDigest ? units.slice(1) : units;
  if (nonDigestUnits.length === 0) return noCompaction(messages);
  if (nonDigestUnits.length === 1 && nonDigestUnits[0].role === "user") {
    return noCompaction(messages);
  }

  const minFirstKeptIndex = hasLeadingDigest ? units[1].end + 1 : units[0].end + 1;
  const pressureMode = force || options.currentTokens > options.contextWindow * hardLimitRatio;

  let promptCount = 0;
  let turnCount = 0;
  for (const message of messages) {
    if (message.role === "user" && !isDigestMessage(message)) promptCount++;
    if (message.role === "assistant") turnCount++;
  }

  const promptSplit = promptCount > keepRecentPrompts ? findPromptSplit(messages, keepRecentPrompts) : -1;
  const turnSplit = turnCount > maxTurns ? findTurnSplit(units, maxTurns) : -1;
  const normalSplit = Math.max(promptSplit, turnSplit);

  if (!pressureMode) {
    if (promptCount <= keepRecentPrompts && turnCount <= maxTurns) {
      return noCompaction(messages);
    }
    if (normalSplit < minFirstKeptIndex) {
      return noCompaction(messages);
    }
    const anchorIndex = normalSplit - 1;
    const tail = messages.slice(anchorIndex + 1);
    return { shouldCompact: true, anchorIndex, tail };
  }

  const pressureSplit = findPressureSplit(messages, units, {
    contextWindow: options.contextWindow,
    targetTailRatio,
    fixedOverheadTokens: options.fixedOverheadTokens ?? 0,
    force,
    hasLeadingDigest,
  });

  const firstKeptIndex = Math.max(pressureSplit, normalSplit);
  if (firstKeptIndex < minFirstKeptIndex || firstKeptIndex > messages.length) {
    return noCompaction(messages);
  }

  const anchorIndex = firstKeptIndex - 1;
  const tail = messages.slice(anchorIndex + 1);
  return { shouldCompact: true, anchorIndex, tail };
}

export interface SanitizeResult {
  messages: Message[];
  keptIndices: number[];
}

const DIGEST_TAG_OPEN = "<compaction-digest";
const DIGEST_TAG_CLOSE = "</compaction-digest";

export function sanitizeDigestContent(digest: string): string {
  return digest.replaceAll(DIGEST_TAG_CLOSE, "</compaction-digest'").replaceAll(DIGEST_TAG_OPEN, "<compaction-digest'");
}

export function isDegenerateDigest(digest: string): boolean {
  return digest.trim().length < 50;
}

export function sanitizeToolCallPairs(messages: Message[]): SanitizeResult {
  const result: Message[] = [];
  const keptIndices: number[] = [];
  const validToolCallIds = new Set<string>();

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role === "assistant") {
      const am = msg as AssistantMessage;
      if (am.stopReason === "error" || am.stopReason === "aborted") {
        continue;
      }
      for (const block of am.content) {
        if (block.type === "toolCall") {
          validToolCallIds.add((block as ToolCall).id);
        }
      }
      result.push(msg);
      keptIndices.push(i);
    } else if (msg.role === "toolResult") {
      const tr = msg as ToolResultMessage;
      if (validToolCallIds.has(tr.toolCallId)) {
        result.push(msg);
        keptIndices.push(i);
      }
    } else {
      result.push(msg);
      keptIndices.push(i);
    }
  }

  return { messages: result, keptIndices };
}
