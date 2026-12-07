import type { Message } from "@earendil-works/pi-ai";
import type { Context } from "../../cordis.js";
import type { TurnEnd } from "../../services/session/events.js";
import { deriveMessageEntries } from "../../services/sessions/fold.js";
import { estimateTokens } from "../../utils/token-estimate.js";
import {
  generateDigest,
  planCompaction,
  sanitizeDigestContent,
  sanitizeToolCallPairs,
} from "./compaction.js";
import { summarizeForCompaction } from "./summarize.js";

const HARD_LIMIT_RATIO = 0.9;
const FALLBACK_CONTEXT_WINDOW = 32768;

export async function maybeCompactLog(turn: TurnEnd, sessionId: string, log: Context["logger"]): Promise<void> {
  const projected = deriveMessageEntries(turn.log.events);
  const messages = projected.map((entry) => entry.message as Message);

  const { currentTokens, contextWindow, systemPromptTokens } = turn.context;
  const window = contextWindow ?? FALLBACK_CONTEXT_WINDOW;

  const plan = planCompaction(messages, { currentTokens, contextWindow: window });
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

    const summary = await summarizeForCompaction(turn, messages, currentTokens);
    let digestContent: string;
    let digestSource: "llm" | "mechanical";
    if (summary) {
      digestContent = summary.digest;
      digestSource = "llm";
    } else if (currentTokens > window * HARD_LIMIT_RATIO) {
      digestContent = sanitizeDigestContent(generateDigest(messages.slice(0, plan.anchorIndex + 1)));
      digestSource = "mechanical";
    } else {
      log.warn("llm summary unavailable, skipping compaction this turn: session=%s", sessionId);
      return;
    }

    const postEstimate = systemPromptTokens + estimateTokens(sanitized.messages);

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
