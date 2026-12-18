import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { Context } from "../../cordis.js";
import type { CompactionMode, CompactionRequest, TurnEnd } from "../../services/session/events.js";
import { deriveMessageEntries } from "../../services/sessions/fold.js";
import { estimateTokens } from "../../utils/token-estimate.js";
import {
  generateDigest,
  planCompaction,
  sanitizeDigestContent,
  sanitizeToolCallPairs,
} from "./compaction.js";
import { computeSummaryTokenBudget, summarizeForCompaction } from "./summarize.js";

const HARD_LIMIT_RATIO = 0.9;
const PRE_TURN_THRESHOLD_RATIO = 0.85;
const FALLBACK_CONTEXT_WINDOW = 32768;
const SUMMARIZE_MESSAGE_CHAR_CAP = 8_000;
const MIN_SUMMARY_INPUT_CHARS = 4_000;

function truncateBlockText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.4);
  const tail = Math.max(0, maxChars - head - 32);
  return `${text.slice(0, head)}\n...[truncated for summary]...\n${text.slice(text.length - tail)}`;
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
  if (totalChars <= totalCharBudget) return capped;

  const perMsgCap = Math.max(200, Math.floor(totalCharBudget / Math.max(1, capped.length)));
  const tightened = capped.map((msg) => capMessageForSummary(msg, perMsgCap));

  let acc = 0;
  const kept: Message[] = [];
  for (let i = tightened.length - 1; i >= 0; i--) {
    const size = messageCharSize(tightened[i]);
    if (kept.length > 0 && acc + size > totalCharBudget) break;
    kept.push(tightened[i]);
    acc += size;
  }
  kept.reverse();
  return kept;
}

function isFailedOrAbortedTail(messages: readonly Message[]): boolean {
  const last = messages[messages.length - 1];
  if (!last || last.role !== "assistant") return false;
  const stopReason = (last as AssistantMessage).stopReason;
  return stopReason === "error" || stopReason === "aborted";
}

export async function maybeCompactLog(
  turn: TurnEnd | CompactionRequest,
  sessionId: string,
  log: Context["logger"],
  mode: CompactionMode = "post-turn",
): Promise<void> {
  const request = turn as Partial<CompactionRequest>;
  const ignoreSeqs = request.ignoreSeqs;
  const rawProjected = deriveMessageEntries(turn.log.events);
  const projected =
    ignoreSeqs && ignoreSeqs.size > 0
      ? rawProjected.filter((entry) => !ignoreSeqs.has(entry.seq))
      : rawProjected;
  const messages = projected.map((entry) => entry.message as Message);

  if (mode === "post-turn" && isFailedOrAbortedTail(messages)) return;

  const { currentTokens, contextWindow, systemPromptTokens, toolSchemaTokens = 0 } = turn.context;
  const window = contextWindow ?? FALLBACK_CONTEXT_WINDOW;
  const fixedOverheadTokens = systemPromptTokens + toolSchemaTokens;

  const plan = planCompaction(messages, {
    currentTokens,
    contextWindow: window,
    thresholdRatio: mode === "pre-turn" ? PRE_TURN_THRESHOLD_RATIO : undefined,
    hardLimitRatio: mode === "pre-turn" ? PRE_TURN_THRESHOLD_RATIO : HARD_LIMIT_RATIO,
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
      mode === "post-turn" && currentTokens <= window * PRE_TURN_THRESHOLD_RATIO
        ? messages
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
    } else if (mode === "overflow" || currentTokens > window * HARD_LIMIT_RATIO) {
      digestContent = sanitizeDigestContent(generateDigest(messages.slice(0, plan.anchorIndex + 1)));
      digestSource = "mechanical";
    } else {
      log.warn("llm summary unavailable, skipping compaction this turn: session=%s", sessionId);
      return;
    }

    const postEstimate = fixedOverheadTokens + estimateTokens(sanitized.messages);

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
