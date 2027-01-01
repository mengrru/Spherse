import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { Context } from "../../cordis.js";
import type { CompactionMode, CompactionRequest, TurnEnd } from "../../services/session/events.js";
import type { SessionEvent } from "../../services/sessions/events.js";
import {
  estimateTokens,
  FALLBACK_CONTEXT_WINDOW,
  PRE_TURN_COMPACT_RATIO,
} from "../../utils/token-estimate.js";
import {
  DEFAULT_HARD_LIMIT_RATIO,
  generateDigest,
  groupAtomicRanges,
  planCompaction,
  sanitizeDigestContent,
  sanitizeToolCallPairs,
} from "./compaction.js";
import { computeSummaryTokenBudget, summarizeForCompaction } from "./summarize.js";

const SUMMARIZE_MESSAGE_CHAR_CAP = 8_000;
const MIN_SUMMARY_INPUT_CHARS = 4_000;

function truncateBlockText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.4);
  const tail = Math.max(0, maxChars - head - 32);
  return `${text.slice(0, head)}\n...[truncated for summary]...\n${text.slice(text.length - tail)}`;
}

function stripImagesForSummary(message: Message): Message {
  if (!Array.isArray(message.content)) return message;
  if (!message.content.some((block) => block.type === "image")) return message;
  return {
    ...message,
    content: message.content.map((block) =>
      block.type === "image"
        ? { type: "text" as const, text: "[Image omitted from summary]" }
        : block,
    ),
  } as Message;
}

function capMessageForSummary(message: Message, maxChars: number): Message {
  if (typeof message.content === "string") {
    if (message.content.length <= maxChars) return message;
    return { ...message, content: truncateBlockText(message.content, maxChars) } as Message;
  }
  if (!Array.isArray(message.content)) return message;

  let changed = false;
  let remaining = maxChars;
  const nextBlocks = message.content.map((block) => {
    if (block.type === "text" && typeof block.text === "string") {
      if (block.text.length <= remaining) {
        remaining -= block.text.length;
        return block;
      }
      changed = true;
      const cap = Math.max(64, remaining);
      remaining = 0;
      return { ...block, text: truncateBlockText(block.text, cap) };
    }
    if (block.type === "thinking" && typeof block.thinking === "string") {
      if (block.thinking.length <= remaining) {
        remaining -= block.thinking.length;
        return block;
      }
      changed = true;
      const cap = Math.max(64, remaining);
      remaining = 0;
      return { ...block, thinking: truncateBlockText(block.thinking, cap) };
    }
    if (block.type === "toolCall") {
      let serialized = "";
      try {
        serialized = JSON.stringify(block.arguments ?? {});
      } catch {
        serialized = "";
      }
      if (serialized.length <= remaining) {
        remaining -= serialized.length;
        return block;
      }
      changed = true;
      const cap = Math.max(64, remaining);
      remaining = 0;
      return {
        ...block,
        arguments: { _truncated: true, preview: truncateBlockText(serialized, cap) },
      };
    }
    if (block.type === "image") {
      changed = true;
      return { type: "text" as const, text: "[Image omitted from summary]" };
    }
    return block;
  });
  return changed ? ({ ...message, content: nextBlocks } as Message) : message;
}

function messageCharSize(message: Message): number {
  if (typeof message.content === "string") return message.content.length;
  if (!Array.isArray(message.content)) return 0;
  let sum = 0;
  for (const block of message.content) {
    if (block.type === "text" && typeof block.text === "string") sum += block.text.length;
    else if (block.type === "thinking" && typeof block.thinking === "string") sum += block.thinking.length;
    else if (block.type === "toolCall") {
      try {
        sum += JSON.stringify(block.arguments ?? {}).length;
      } catch {
        sum += 0;
      }
    }
  }
  return sum;
}

function boundSummaryMessages(
  prefix: readonly Message[],
  contextWindow: number,
  fixedOverheadTokens: number,
  summaryOutputBudget: number,
): Message[] {
  const availableTokens = Math.max(
    1024,
    Math.floor((contextWindow - fixedOverheadTokens - summaryOutputBudget) * 0.7),
  );
  const totalCharBudget = Math.max(MIN_SUMMARY_INPUT_CHARS, availableTokens * 3);
  const capped = prefix.map((msg) => capMessageForSummary(msg, SUMMARIZE_MESSAGE_CHAR_CAP));

  let totalChars = 0;
  for (const msg of capped) totalChars += messageCharSize(msg);
  if (totalChars <= totalCharBudget) return sanitizeToolCallPairs(capped).messages;

  const perMsgCap = Math.max(200, Math.floor(totalCharBudget / Math.max(1, capped.length)));
  const tightened = capped.map((msg) => capMessageForSummary(msg, perMsgCap));

  const units = groupAtomicRanges(tightened).map(({ start, end }) =>
    tightened.slice(start, end + 1),
  );

  let acc = 0;
  const keptUnits: Message[][] = [];
  for (let u = units.length - 1; u >= 0; u--) {
    const unitSize = units[u].reduce((sum, msg) => sum + messageCharSize(msg), 0);
    if (keptUnits.length > 0 && acc + unitSize > totalCharBudget) break;
    keptUnits.push(units[u]);
    acc += unitSize;
  }
  keptUnits.reverse();
  return sanitizeToolCallPairs(keptUnits.flat()).messages;
}

function isFailedOrAbortedTail(
  messages: readonly Message[],
  events: readonly SessionEvent[],
  lastMessageSeq: number | undefined,
): boolean {
  const last = messages[messages.length - 1];
  if (last && last.role === "assistant") {
    const stopReason = (last as AssistantMessage).stopReason;
    if (stopReason === "error" || stopReason === "aborted") return true;
  }
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.type === "turn/end") {
      if (lastMessageSeq === undefined || event.seq > lastMessageSeq) {
        return event.data.reason === "error" || event.data.reason === "aborted";
      }
      break;
    }
  }
  return false;
}

export async function maybeCompactLog(
  turn: TurnEnd | CompactionRequest,
  sessionId: string,
  log: Context["logger"],
  mode: CompactionMode = "post-turn",
): Promise<void> {
  const request = turn as Partial<CompactionRequest>;
  const ignoreSeqs = request.ignoreSeqs;
  const rawProjected = turn.entries;
  const projected =
    ignoreSeqs && ignoreSeqs.size > 0
      ? rawProjected.filter((entry) => !ignoreSeqs.has(entry.seq))
      : rawProjected;
  const messages = projected.map((entry) => entry.message as Message);

  if (
    mode === "post-turn" &&
    isFailedOrAbortedTail(messages, turn.log.events, projected[projected.length - 1]?.seq)
  ) {
    return;
  }

  const { currentTokens, contextWindow, systemPromptTokens, toolSchemaTokens = 0 } = turn.context;
  const window = contextWindow ?? FALLBACK_CONTEXT_WINDOW;
  const fixedOverheadTokens = systemPromptTokens + toolSchemaTokens;

  const plan = planCompaction(messages, {
    currentTokens,
    contextWindow: window,
    thresholdRatio: mode === "pre-turn" ? PRE_TURN_COMPACT_RATIO : undefined,
    hardLimitRatio: mode === "pre-turn" ? PRE_TURN_COMPACT_RATIO : DEFAULT_HARD_LIMIT_RATIO,
    targetTailRatio: request.targetTailRatio,
    fixedOverheadTokens,
    force: mode === "overflow",
  });
  if (!plan.shouldCompact) return;

  const anchorSeq = projected[plan.anchorIndex]?.seq;
  if (anchorSeq === undefined) return;

  try {
    const sanitized = sanitizeToolCallPairs(plan.tail);
    const keptIndices = new Set(sanitized.keptIndices);
    const excludedSeqs = plan.tail.flatMap((_, index) => {
      if (keptIndices.has(index)) return [];
      const seq = projected[plan.anchorIndex + 1 + index]?.seq;
      return seq === undefined ? [] : [seq];
    });

    const summaryBudget = computeSummaryTokenBudget(currentTokens);
    const summaryInput =
      mode === "post-turn" && currentTokens <= window * PRE_TURN_COMPACT_RATIO
        ? messages.map(stripImagesForSummary)
        : boundSummaryMessages(
            messages.slice(0, plan.anchorIndex + 1),
            window,
            fixedOverheadTokens,
            summaryBudget,
          );

    const summary = await summarizeForCompaction(turn, summaryInput, currentTokens, request.signal);
    if (request.signal?.aborted) return;

    let digestContent: string;
    let digestSource: "llm" | "mechanical";
    if (summary) {
      digestContent = summary.digest;
      digestSource = "llm";
    } else if (mode === "overflow" || currentTokens > window * DEFAULT_HARD_LIMIT_RATIO) {
      digestContent = sanitizeDigestContent(generateDigest(messages.slice(0, plan.anchorIndex + 1)));
      digestSource = "mechanical";
    } else {
      log.warn("llm summary unavailable, skipping compaction this turn: session=%s", sessionId);
      return;
    }

    const postEstimate =
      fixedOverheadTokens + estimateTokens(digestContent) + estimateTokens(sanitized.messages);

    await turn.log.appendAndFlush("compaction/applied", {
      anchorSeq,
      digestContent,
      excludedSeqs,
      digestSource,
    });

    log.info(
      "compaction applied: session=%s anchorSeq=%d compactedMessages=%d tokensBefore=%d tokensAfter=%d digestSource=%s",
      sessionId,
      anchorSeq,
      plan.anchorIndex + 1,
      currentTokens,
      postEstimate,
      digestSource,
    );
  } catch (err) {
    log.error(err, "compaction failed, keeping live buffer");
  }
}
