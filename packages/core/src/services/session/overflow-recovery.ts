import type { Agent, AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import { isContextOverflow, type AssistantMessage, type Message } from "@earendil-works/pi-ai";
import type { Context } from "../../cordis.js";
import type { Logger } from "../../logger.js";
import { logAgentEvent } from "../../bridge/agent-events.js";
import { dispatchDelta, type DeltaStages } from "../../bridge/delta-pipeline.js";
import { estimateTokens, readCurrentTokensFromEntries } from "../../utils/token-estimate.js";
import type { SessionEventLog } from "../sessions/event-log.js";
import { deriveMessageEntries } from "../sessions/fold.js";
import type { AttachmentSanitizer } from "./attachments/sanitizer.js";
import type { SessionControlBus } from "./control-bus.js";
import type { CompactionMode } from "./events.js";
import {
  persistAgentEvent,
  persistingControlSink,
  subscribeAgentEvents,
  type RunnerEventHandler,
} from "./turn-events.js";

export const MAX_OVERFLOW_RECOVERIES = 2;

const FALLBACK_CONTEXT_WINDOW = 32_768;
const OVERFLOW_TARGET_TAIL_RATIOS = [0.3, 0] as const;

export interface CompactContextInput {
  readonly mode: CompactionMode;
  readonly liveMessages: readonly AgentMessage[];
  readonly currentTokens: number;
  readonly targetTailRatio?: number;
  readonly ignoreSeqs?: ReadonlySet<number>;
  readonly signal?: AbortSignal;
}

export interface OverflowRecoveryDeps {
  readonly agent: Agent;
  readonly eventLog: SessionEventLog;
  readonly controlBus: SessionControlBus;
  readonly sanitizer: AttachmentSanitizer | null;
  readonly eventLogger: Logger;
  readonly log: Context["logger"];
  readonly sessionId: string;
  readonly onEvent: RunnerEventHandler;
  readonly contextWindow: () => number | null;
  readonly isClosing: () => boolean;
  readonly isAborted: () => boolean;
  readonly setRecoveryAbortController: (controller: AbortController | null) => void;
  readonly runInitial: () => Promise<void>;
  readonly compactContext: (input: CompactContextInput) => Promise<void>;
  readonly syncBufferFromLog: () => void;
  readonly syncBufferFromLogWithHydration: () => void;
  readonly flushAfterAgent: (promptError: unknown) => Promise<void>;
}

export interface OverflowRecoveryResult {
  readonly silentOverflow: boolean;
}

export interface SilentOverflowDeps {
  readonly agent: Agent;
  readonly eventLog: SessionEventLog;
  readonly log: Context["logger"];
  readonly sessionId: string;
  readonly contextWindow: () => number | null;
  readonly setRecoveryAbortController: (controller: AbortController | null) => void;
  readonly compactContext: (input: CompactContextInput) => Promise<void>;
  readonly syncBufferFromLog: () => void;
}

interface SuppressedOverflow {
  readonly kind: "pure" | "degraded";
  readonly events: AgentEvent[];
  readonly failedSeq?: number;
}

interface RecoveryCapture {
  attemptIndex: number;
  bufferedStart: AgentEvent | null;
  flushedStart: boolean;
  suppressedOverflow: SuppressedOverflow | null;
  silentOverflow: boolean;
}

function isRecoverableOverflowMessage(
  message: AssistantMessage,
  contextWindow: number | undefined,
): boolean {
  if (!isContextOverflow(message, contextWindow)) return false;
  if (message.stopReason === "error") return true;
  if (message.stopReason === "length" && message.usage.output === 0) return true;
  return false;
}

function wireOverflowEventGate(deps: OverflowRecoveryDeps): {
  unsubscribe: () => void;
  restore: () => void;
  capture: RecoveryCapture;
  emitThroughPipeline: (event: AgentEvent) => void;
} {
  const { agent, eventLog, controlBus, sanitizer, eventLogger, onEvent } = deps;
  const pipeline: DeltaStages = {
    log: (event) => logAgentEvent(eventLogger, event),
    sanitize: sanitizer ? sanitizer.transform : (event) => event,
    persist: (event) => persistAgentEvent(eventLog, event),
  };
  const emitThroughPipeline = (event: AgentEvent): void => {
    dispatchDelta(event, pipeline, onEvent);
  };

  const capture: RecoveryCapture = {
    attemptIndex: 0,
    bufferedStart: null,
    flushedStart: false,
    suppressedOverflow: null,
    silentOverflow: false,
  };

  const flushBufferedStart = (): void => {
    if (capture.bufferedStart !== null) {
      const startEvent = capture.bufferedStart;
      capture.bufferedStart = null;
      capture.flushedStart = true;
      emitThroughPipeline(startEvent);
    }
  };

  const unsubscribe = subscribeAgentEvents(agent, (event) => {
    if (event.type === "agent_start") {
      if (capture.attemptIndex === 0) {
        emitThroughPipeline(event);
      }
      return;
    }

    if (event.type === "message_start") {
      if (event.message.role === "assistant") {
        capture.bufferedStart = event;
        capture.flushedStart = false;
        return;
      }
      emitThroughPipeline(event);
      return;
    }

    if (event.type === "message_update") {
      flushBufferedStart();
      emitThroughPipeline(event);
      return;
    }

    if (event.type === "message_end") {
      if (event.message.role !== "assistant") {
        emitThroughPipeline(event);
        return;
      }
      const assistantMsg = event.message as AssistantMessage;
      const cw = deps.contextWindow() ?? undefined;
      if (isContextOverflow(assistantMsg, cw) && assistantMsg.stopReason === "stop") {
        capture.silentOverflow = true;
        flushBufferedStart();
        emitThroughPipeline(event);
        return;
      }
      const canRecover =
        isRecoverableOverflowMessage(assistantMsg, cw) &&
        capture.attemptIndex < MAX_OVERFLOW_RECOVERIES &&
        !deps.isClosing() &&
        !deps.isAborted() &&
        !eventLog.hasWriteError;

      if (!canRecover) {
        flushBufferedStart();
        emitThroughPipeline(event);
        return;
      }

      if (!capture.flushedStart) {
        const startEvent = capture.bufferedStart;
        capture.bufferedStart = null;
        capture.suppressedOverflow = {
          kind: "pure",
          events: startEvent ? [startEvent, event] : [event],
        };
        return;
      }

      emitThroughPipeline(event);
      const lastLogged = eventLog.events[eventLog.events.length - 1];
      const failedSeq = lastLogged?.type === "assistant/message" ? lastLogged.seq : undefined;
      capture.suppressedOverflow = {
        kind: "degraded",
        events: [],
        failedSeq,
      };
      return;
    }

    if (event.type === "turn_end") {
      if (capture.suppressedOverflow !== null) {
        capture.suppressedOverflow.events.push(event);
        return;
      }
      emitThroughPipeline(event);
      return;
    }

    if (event.type === "agent_end") {
      if (capture.suppressedOverflow !== null) {
        capture.suppressedOverflow.events.push(event);
        return;
      }
      flushBufferedStart();
      emitThroughPipeline(event);
      return;
    }

    emitThroughPipeline(event);
  });

  const previousSink = controlBus.swapEventSink(persistingControlSink(eventLog, onEvent, deps.log));
  return {
    unsubscribe,
    restore: () => controlBus.swapEventSink(previousSink),
    capture,
    emitThroughPipeline,
  };
}

export async function runTurnWithOverflowRecovery(
  deps: OverflowRecoveryDeps,
): Promise<OverflowRecoveryResult> {
  const { agent, eventLog, log, sessionId, onEvent } = deps;
  const wired = wireOverflowEventGate(deps);
  const { capture, emitThroughPipeline } = wired;
  const replaySuppressed = (suppressed: SuppressedOverflow): void => {
    for (const evt of suppressed.events) {
      emitThroughPipeline(evt);
    }
  };

  try {
    while (true) {
      let promptError: unknown;
      try {
        if (capture.attemptIndex === 0) {
          await deps.runInitial();
        } else {
          await agent.continue();
        }
      } catch (err) {
        promptError = err;
      }

      if (promptError !== undefined) {
        if (capture.suppressedOverflow !== null) {
          replaySuppressed(capture.suppressedOverflow);
          capture.suppressedOverflow = null;
        }
        await deps.flushAfterAgent(promptError);
      }

      const suppressed = capture.suppressedOverflow;
      if (suppressed === null) {
        break;
      }

      if (deps.isClosing() || deps.isAborted() || eventLog.hasWriteError) {
        replaySuppressed(suppressed);
        capture.suppressedOverflow = null;
        break;
      }

      const ignoreSeqs =
        suppressed.failedSeq !== undefined ? new Set([suppressed.failedSeq]) : undefined;
      const entriesBefore = deriveMessageEntries(eventLog.events).filter(
        (entry) => !ignoreSeqs?.has(entry.seq),
      );
      const messagesBefore = entriesBefore.map((entry) => entry.message as Message);
      const tokensBefore = estimateTokens(messagesBefore);
      const window = deps.contextWindow() ?? FALLBACK_CONTEXT_WINDOW;
      const eventsBefore = eventLog.events.length;

      const controller = new AbortController();
      deps.setRecoveryAbortController(controller);
      try {
        await deps.compactContext({
          mode: "overflow",
          liveMessages: messagesBefore as AgentMessage[],
          currentTokens: Math.max(window, tokensBefore) + 1,
          targetTailRatio: OVERFLOW_TARGET_TAIL_RATIOS[capture.attemptIndex] ?? 0,
          ignoreSeqs,
          signal: controller.signal,
        });
      } catch (err) {
        log.warn(err, "overflow recovery compaction failed: session=%s", sessionId);
      } finally {
        deps.setRecoveryAbortController(null);
      }

      if (deps.isClosing() || deps.isAborted()) {
        if (!eventLog.hasWriteError) {
          eventLog.append("turn/end", { reason: "aborted" });
        }
        if (!deps.isClosing()) {
          deps.syncBufferFromLog();
        }
        onEvent({ type: "agent_end", messages: [] });
        capture.suppressedOverflow = null;
        break;
      }

      const compacted =
        eventLog.events.length > eventsBefore &&
        eventLog.events
          .slice(eventsBefore)
          .some((event) => event.type === "compaction/applied");
      const entriesAfter = deriveMessageEntries(eventLog.events).filter(
        (entry) => !ignoreSeqs?.has(entry.seq),
      );
      const messagesAfter = entriesAfter.map((entry) => entry.message as Message);
      const tokensAfter = estimateTokens(messagesAfter);
      const lastAfter = messagesAfter[messagesAfter.length - 1];
      const shrank =
        compacted &&
        (tokensAfter < tokensBefore || entriesAfter.length < entriesBefore.length) &&
        lastAfter !== undefined &&
        lastAfter.role !== "assistant";

      if (!shrank) {
        log.warn(
          "overflow recovery could not shrink context further, surfacing provider error: session=%s attempt=%d",
          sessionId,
          capture.attemptIndex + 1,
        );
        replaySuppressed(suppressed);
        if (!deps.isClosing()) {
          deps.syncBufferFromLog();
        }
        capture.suppressedOverflow = null;
        break;
      }

      if (suppressed.kind === "degraded" && suppressed.failedSeq !== undefined) {
        await eventLog.appendAndFlush("turn/retried", {
          abandonedSeqs: [suppressed.failedSeq],
        });
      }

      deps.syncBufferFromLogWithHydration();
      capture.suppressedOverflow = null;
      capture.bufferedStart = null;
      capture.flushedStart = false;
      capture.attemptIndex += 1;
      log.info(
        "context overflow recovered via compaction, continuing turn: session=%s attempt=%d tokensBefore=%d tokensAfter=%d",
        sessionId,
        capture.attemptIndex,
        tokensBefore,
        tokensAfter,
      );
    }

    await deps.flushAfterAgent(undefined);
    return { silentOverflow: capture.silentOverflow };
  } finally {
    wired.unsubscribe();
    wired.restore();
  }
}

export async function runSilentOverflowCompaction(deps: SilentOverflowDeps): Promise<void> {
  const { agent, eventLog, log, sessionId } = deps;
  const eventsBefore = eventLog.events.length;
  const entries = deriveMessageEntries(eventLog.events);
  const currentTokens = readCurrentTokensFromEntries(
    entries,
    agent.state.messages,
    agent.state.systemPrompt,
    agent.state.tools,
  );
  const controller = new AbortController();
  deps.setRecoveryAbortController(controller);
  try {
    await deps.compactContext({
      mode: "overflow",
      liveMessages: agent.state.messages,
      currentTokens: Math.max(deps.contextWindow() ?? FALLBACK_CONTEXT_WINDOW, currentTokens) + 1,
      signal: controller.signal,
    });
  } catch (err) {
    log.warn(err, "silent overflow compaction failed: session=%s", sessionId);
  } finally {
    deps.setRecoveryAbortController(null);
  }
  if (eventLog.events.length !== eventsBefore) {
    deps.syncBufferFromLog();
  }
}
