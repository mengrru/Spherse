import type { Message } from "@earendil-works/pi-ai";
import type { TurnEnd } from "../../services/session/events.js";
import { isDegenerateDigest, sanitizeDigestContent } from "./compaction.js";

const SUMMARY_BUDGET_RATIO = 0.05;
const MIN_SUMMARY_TOKEN_BUDGET = 1500;
const MAX_SUMMARY_TOKEN_BUDGET = 16_000;

export function computeSummaryTokenBudget(currentTokens: number): number {
  if (!Number.isFinite(currentTokens)) return MAX_SUMMARY_TOKEN_BUDGET;
  const scaled = Math.round(currentTokens * SUMMARY_BUDGET_RATIO);
  return Math.min(MAX_SUMMARY_TOKEN_BUDGET, Math.max(MIN_SUMMARY_TOKEN_BUDGET, scaled));
}

export function buildSummaryInstruction(tokenBudget: number): string {
  return `Summarize this conversation to compact the context window.

- Focus on the earlier conversation; recent messages will be kept verbatim in the context.
- If the conversation already starts with a <compaction-digest> summary, integrate it as prior history instead of repeating it.
- First identify the nature of this conversation (task-oriented, emotional companionship, roleplay, or mixed), then apply matching priorities:
  - Task-oriented: preserve the user's goals, preferences and explicit instructions; key decisions and their rationale; involved file paths, data files (*.data.json) and generated artifacts (HTML pages, images); unfinished work and user expectations.
  - Emotional companionship / roleplay: preserve the relationship trajectory and how it evolved; the user's emotional context and recurring themes; key personal facts the user shared; shared jokes, nicknames and promises; unresolved emotional threads (things the user said they would follow up on). Do NOT strip these as "irrelevant exploration" — in this mode they are the substance of the conversation.
- Drop: greetings, raw tool output details, and exploration irrelevant to the conversation's purpose.
- Do not call any tool. Output the summary directly.
- Output structured Markdown, at most ${tokenBudget} tokens.
- Write the summary in the dominant language of the user's messages.`;
}

export interface SummarizeResult {
  digest: string;
}

export async function summarizeForCompaction(
  turn: Pick<TurnEnd, "summarize" | "context">,
  foldMessages: readonly Message[],
  currentTokens: number,
  signal?: AbortSignal,
): Promise<SummarizeResult | null> {
  const tokenBudget = computeSummaryTokenBudget(currentTokens);
  const maxTokens =
    turn.context.maxOutputTokens === null ? tokenBudget : Math.min(tokenBudget, turn.context.maxOutputTokens);
  const outcome = await turn.summarize({
    messages: foldMessages,
    maxTokens,
    instruction: buildSummaryInstruction(maxTokens),
    ...(signal !== undefined ? { signal } : {}),
  });
  if (!outcome) return null;
  if (isDegenerateDigest(outcome.text)) return null;
  return { digest: sanitizeDigestContent(outcome.text) };
}
