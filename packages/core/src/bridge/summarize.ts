import type { Agent, StreamFn } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import { normalizeContext, toToolDeclaration } from "@earendil-works/pi-ai";
import type { Context } from "../cordis.js";
import type { SummarizeInput, SummarizeOutcome } from "../services/session/events.js";

const SUMMARIZE_TIMEOUT_MS = 60_000;

export interface SummarizerInput {
  readonly agent: Agent;
  readonly model: () => Model<Api> | undefined;
  readonly baseStreamFn: () => StreamFn | undefined;
  readonly sessionId: string;
  readonly log: Context["logger"];
}

export type Summarizer = (input: SummarizeInput) => Promise<SummarizeOutcome | null>;

export function createSummarizer(input: SummarizerInput): Summarizer {
  const { agent, model, baseStreamFn, sessionId, log } = input;
  return async (request) => {
    const current = model();
    const streamFn = baseStreamFn();
    if (!current || !streamFn) return null;
    if (request.signal?.aborted) return null;

    const llmMessages = await agent.convertToLlm([...request.messages]);
    const context = normalizeContext({
      systemPrompt: agent.state.systemPrompt,
      tools: agent.state.tools.map(toToolDeclaration),
      messages: [...llmMessages, { role: "user", content: request.instruction, timestamp: Date.now() }],
    });

    const controller = new AbortController();
    const onAbort = (): void => controller.abort();
    request.signal?.addEventListener("abort", onAbort);
    if (request.signal?.aborted) controller.abort();
    const timer = setTimeout(onAbort, SUMMARIZE_TIMEOUT_MS);

    try {
      const stream = await streamFn(current, context, {
        sessionId,
        disableContinuation: true,
        maxTokens: request.maxTokens,
        signal: controller.signal,
      });
      const finalMessage = await stream.result();
      if (finalMessage.stopReason === "error" || finalMessage.stopReason === "aborted") {
        return null;
      }
      if (finalMessage.stopReason === "length") {
        log.warn(
          "summary hit the token budget, digest may be truncated: session=%s maxTokens=%d",
          sessionId,
          request.maxTokens,
        );
      }
      const text = finalMessage.content
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("")
        .trim();
      return { text };
    } catch (err) {
      log.warn(err, "summary request failed: session=%s", sessionId);
      return null;
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener("abort", onAbort);
    }
  };
}
