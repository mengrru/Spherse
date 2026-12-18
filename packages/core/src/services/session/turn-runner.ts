import type {
  Agent,
  AgentEvent,
  AgentMessage,
  AgentRequestUpdate,
  PrepareRequestContext,
} from "@earendil-works/pi-agent-core";
import {
  getCurrentSystemMessage,
  isContextOverflow,
  type AssistantMessage,
  type Message,
} from "@earendil-works/pi-ai";
import type { Context } from "../../cordis.js";
import type { Logger } from "../../logger.js";
import { NotFoundError, ValidationError } from "../../errors.js";
import { logAgentEvent } from "../../bridge/agent-events.js";
import { dispatchDelta, type DeltaStages } from "../../bridge/delta-pipeline.js";
import {
  estimateTokens,
  readCurrentTokens,
  readCurrentTokensFromEntries,
} from "../../utils/token-estimate.js";
import type { ProjectService } from "../project/project-service.js";
import type { SessionEventLog } from "../sessions/event-log.js";
import type { SessionEvent, SendMessageMeta } from "../sessions/events.js";
import { collectAbandonedSeqs, deriveMessageEntries, deriveMessages } from "../sessions/fold.js";
import type { TurnContextSnapshot } from "../sessions/types.js";
import {
  hydrateUserMessageAttachments,
  prepareAttachmentUserMessage,
  stripUserAttachments,
  type Attachment,
  type UserMessageWithAttachments,
} from "./attachments/index.js";
import { createAttachmentSanitizer, type AttachmentSanitizer } from "./attachments/sanitizer.js";
import type { Contributions } from "./contributions.js";
import type { SessionControlBus } from "./control-bus.js";
import type { CompactionMode } from "./events.js";
import { computeTurnStats, type SessionStatus } from "./status.js";
import { retainLeadingSystem, withoutLeadingSystem } from "./system-message.js";
import {
  persistAgentEvent,
  persistingControlSink,
  subscribeAgentEvents,
  type RunnerEventHandler,
} from "./turn-events.js";

export type { RunnerEventHandler } from "./turn-events.js";
export type { SendMessageMeta } from "../sessions/events.js";

export const MAX_OVERFLOW_RECOVERIES = 2;
export const PRE_TURN_COMPACT_RATIO = 0.85;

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

export interface TurnLifecycle {
  resolvePendingReload(): Promise<void>;
  prepareTurn(): Promise<void>;
  compactContext(input: CompactContextInput): Promise<void>;
  finishTurn(): Promise<void>;
}

export interface TurnRunnerInput {
  readonly agent: Agent;
  readonly eventLog: SessionEventLog;
  readonly controlBus: SessionControlBus;
  readonly project: ProjectService;
  readonly sessionId: string;
  readonly lifecycle: TurnLifecycle;
  readonly contributions: () => Contributions;
  readonly log: Context["logger"];
  readonly eventLogger: Logger;
}

interface ActiveHydration {
  readonly full: AgentMessage;
  readonly stripped: AgentMessage;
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

export class TurnRunner {
  private readonly input: TurnRunnerInput;
  private inFlight = false;
  private turnDone: Promise<void> = Promise.resolve();
  private closing = false;
  private turnAborted = false;
  private activeHydration: ActiveHydration | null = null;
  private recoveryAbortController: AbortController | null = null;

  constructor(input: TurnRunnerInput) {
    this.input = input;
  }

  isBusy(): boolean {
    return this.inFlight;
  }

  get settled(): Promise<void> {
    return this.turnDone;
  }

  beginClosing(): void {
    this.closing = true;
  }

  async prepareRequest(
    request: PrepareRequestContext,
    signal?: AbortSignal,
  ): Promise<AgentRequestUpdate | undefined> {
    if (this.closing || this.turnAborted || signal?.aborted) return undefined;

    const { agent, eventLog, lifecycle, log, sessionId } = this.input;
    const window = this.contextWindow() ?? FALLBACK_CONTEXT_WINDOW;
    const liveMessages = request.context.messages;
    const entries = deriveMessageEntries(eventLog.events);
    const currentTokens = readCurrentTokensFromEntries(
      entries,
      liveMessages,
      agent.state.systemPrompt,
      agent.state.tools,
    );

    if (currentTokens <= window * PRE_TURN_COMPACT_RATIO) {
      return undefined;
    }

    const eventsBefore = eventLog.events.length;
    try {
      await lifecycle.compactContext({
        mode: "pre-turn",
        liveMessages,
        currentTokens,
        signal,
      });
    } catch (err) {
      log.warn(err, "pre-turn compaction failed, proceeding with current context: session=%s", sessionId);
      return undefined;
    }

    if (eventLog.events.length === eventsBefore) return undefined;

    const derived = this.applyActiveHydration(deriveMessages(eventLog.events));
    const systemMessage = getCurrentSystemMessage(request.context.messages as Message[]);
    const nextMessages = systemMessage
      ? [systemMessage as AgentMessage, ...derived]
      : derived;
    agent.state.messages = nextMessages;
    return {
      context: {
        ...request.context,
        messages: nextMessages,
      },
    };
  }

  async sendMessage(
    message: string,
    attachments: ReadonlyArray<Attachment>,
    onEvent: RunnerEventHandler,
    meta?: SendMessageMeta,
  ): Promise<void> {
    const finish = this.beginTurn();
    let sanitizer: AttachmentSanitizer | null = null;
    let unsubscribe: (() => void) | undefined;
    let restoreSink: (() => void) | undefined;
    try {
      await this.input.lifecycle.resolvePendingReload();
      await this.input.lifecycle.prepareTurn();
      const userMessage = await this.prepareUserMessage(message, attachments);
      const sanitizedUserMessage =
        attachments.length > 0 ? stripUserAttachments(userMessage, attachments) : userMessage;
      if (attachments.length > 0) {
        sanitizer = createAttachmentSanitizer(attachments, {
          full: userMessage,
          stripped: sanitizedUserMessage as UserMessageWithAttachments,
        });
        this.activeHydration = {
          full: userMessage as AgentMessage,
          stripped: sanitizedUserMessage as AgentMessage,
        };
      }
      this.ensureNotClosing();
      await this.input.eventLog.appendBatchAndFlush([
        {
          type: "user/message",
          data: {
            message: sanitizedUserMessage as never,
            ...(meta?.source !== undefined ? { source: meta.source } : {}),
            ...(meta?.triggerName !== undefined ? { triggerName: meta.triggerName } : {}),
          },
        },
        { type: "turn/start", data: {} },
      ]);
      const wired = this.wireRecoveryEvents(sanitizer, onEvent);
      unsubscribe = wired.unsubscribe;
      restoreSink = wired.restore;

      await this.runWithOverflowRecovery(
        () => this.input.agent.prompt(userMessage),
        wired.capture,
        wired.emitThroughPipeline,
        onEvent,
      );
    } finally {
      this.settleTurn(finish, sanitizer, unsubscribe, restoreSink);
    }
  }

  async retryLastTurn(onEvent: RunnerEventHandler): Promise<void> {
    const finish = this.beginTurn();
    let sanitizer: AttachmentSanitizer | null = null;
    let unsubscribe: (() => void) | undefined;
    let restoreSink: (() => void) | undefined;
    try {
      await this.input.lifecycle.resolvePendingReload();
      const lastEvent = this.lastRetryableEvent();
      await this.input.lifecycle.prepareTurn();
      const retryHydration = await this.prepareRetryAttachmentHydration(lastEvent.seq);
      this.ensureNotClosing();
      await this.input.eventLog.appendBatchAndFlush([
        { type: "turn/retried", data: { abandonedSeqs: [lastEvent.seq] } },
        { type: "turn/start", data: {} },
      ]);
      if (retryHydration) {
        this.activeHydration = {
          full: retryHydration.full as AgentMessage,
          stripped: retryHydration.stripped as AgentMessage,
        };
        sanitizer = createAttachmentSanitizer(retryHydration.attachments, {
          full: retryHydration.full,
          stripped: retryHydration.stripped,
        });
      }
      this.syncBufferFromLogWithHydration();
      const wired = this.wireRecoveryEvents(sanitizer, onEvent);
      unsubscribe = wired.unsubscribe;
      restoreSink = wired.restore;

      await this.runWithOverflowRecovery(
        () => this.input.agent.continue(),
        wired.capture,
        wired.emitThroughPipeline,
        onEvent,
      );
    } finally {
      this.settleTurn(finish, sanitizer, unsubscribe, restoreSink);
    }
  }

  async withdrawLastTurn(): Promise<number> {
    this.ensureNotBusy();
    const events = this.input.eventLog.events;
    const lastUserEvent = [...events].reverse().find((event) => event.type === "user/message");
    if (!lastUserEvent || collectAbandonedSeqs(events).has(lastUserEvent.seq)) {
      throw new ValidationError(`Session "${this.input.sessionId}" has no user message to withdraw`);
    }
    const lastCompaction = [...events].reverse().find((event) => event.type === "compaction/applied");
    if (lastCompaction && lastUserEvent.seq <= lastCompaction.data.anchorSeq) {
      throw new ValidationError(
        `Session "${this.input.sessionId}" last turn is already compacted into a digest and cannot be withdrawn`,
      );
    }
    await this.input.eventLog.appendAndFlush("turn/withdrawn", { seq: lastUserEvent.seq });
    this.syncBufferFromLog();
    return lastUserEvent.seq;
  }

  abort(): void {
    this.turnAborted = true;
    this.recoveryAbortController?.abort();
    try {
      this.input.controlBus.rejectAll("session aborted");
    } catch (err) {
      this.input.log.warn(err, "control bus cleanup during abort failed; agent abort still proceeds");
    }
    this.input.agent.abort();
  }

  getStatus(): SessionStatus {
    const { agent, eventLog } = this.input;
    const messages = withoutLeadingSystem(agent.state.messages);
    const currentTokens = eventLog?.events
      ? readCurrentTokensFromEntries(
          deriveMessageEntries(eventLog.events),
          agent.state.messages,
          agent.state.systemPrompt,
          agent.state.tools,
        )
      : readCurrentTokens(messages, agent.state.systemPrompt, agent.state.tools);
    return {
      currentTokens,
      contextWindowLimit: this.contextWindow(),
      ...computeTurnStats(messages),
      running: this.inFlight,
    };
  }

  contextWindow(): number | null {
    return (this.input.agent.state.model as { contextWindow?: number } | undefined)?.contextWindow ?? null;
  }

  maxOutputTokens(): number | null {
    return (this.input.agent.state.model as { maxTokens?: number } | undefined)?.maxTokens ?? null;
  }

  getTurnContext(): TurnContextSnapshot {
    const { agent } = this.input;
    const raw = structuredClone(agent.state.messages);
    const converted = agent.convertToLlm(raw);
    let llmMessages: AgentMessage[];
    if (Array.isArray(converted)) {
      llmMessages = converted as AgentMessage[];
    } else {
      this.input.log.warn("convertToLlm returned a promise; turn context falls back to raw buffer");
      llmMessages = raw;
    }
    for (const transform of this.input.contributions().previewTransforms) {
      llmMessages = transform(llmMessages);
    }
    return {
      sessionId: this.input.sessionId,
      capturedAt: new Date().toISOString(),
      systemPrompt: agent.state.systemPrompt,
      messages: llmMessages,
      tools: agent.state.tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? "",
        parameters: structuredClone(tool.parameters),
      })),
    };
  }

  syncBufferFromLog(): void {
    const { agent, eventLog } = this.input;
    agent.state.messages = retainLeadingSystem(agent.state.messages, deriveMessages(eventLog.events));
  }

  private syncBufferFromLogWithHydration(): void {
    const { agent, eventLog } = this.input;
    const derived = this.applyActiveHydration(deriveMessages(eventLog.events));
    const systemMessage = getCurrentSystemMessage(agent.state.messages as Message[]);
    agent.state.messages = systemMessage
      ? [systemMessage as AgentMessage, ...derived]
      : retainLeadingSystem(agent.state.messages, derived);
  }

  private applyActiveHydration(messages: readonly AgentMessage[]): AgentMessage[] {
    if (!this.activeHydration) return [...messages];
    const { full, stripped } = this.activeHydration;
    return messages.map((msg) => (msg === stripped ? full : msg));
  }

  private wireRecoveryEvents(
    sanitizer: AttachmentSanitizer | null,
    onEvent: RunnerEventHandler,
  ): {
    unsubscribe: () => void;
    restore: () => void;
    capture: RecoveryCapture;
    emitThroughPipeline: (event: AgentEvent) => void;
  } {
    const { agent, eventLog, controlBus, eventLogger } = this.input;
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
        const cw = this.contextWindow() ?? undefined;
        if (isContextOverflow(assistantMsg, cw) && assistantMsg.stopReason === "stop") {
          capture.silentOverflow = true;
          flushBufferedStart();
          emitThroughPipeline(event);
          return;
        }
        const canRecover =
          isRecoverableOverflowMessage(assistantMsg, cw) &&
          capture.attemptIndex < MAX_OVERFLOW_RECOVERIES &&
          !this.closing &&
          !this.turnAborted &&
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

    const previousSink = controlBus.swapEventSink(persistingControlSink(eventLog, onEvent, this.input.log));
    return {
      unsubscribe,
      restore: () => controlBus.swapEventSink(previousSink),
      capture,
      emitThroughPipeline,
    };
  }

  private async runWithOverflowRecovery(
    runInitial: () => Promise<void>,
    capture: RecoveryCapture,
    emitThroughPipeline: (event: AgentEvent) => void,
    onEvent: RunnerEventHandler,
  ): Promise<void> {
    const { eventLog, lifecycle, log, sessionId } = this.input;
    const replaySuppressed = (suppressed: SuppressedOverflow): void => {
      for (const evt of suppressed.events) {
        emitThroughPipeline(evt);
      }
    };

    while (true) {
      let promptError: unknown;
      try {
        if (capture.attemptIndex === 0) {
          await runInitial();
        } else {
          await this.input.agent.continue();
        }
      } catch (err) {
        promptError = err;
      }

      if (promptError !== undefined) {
        if (capture.suppressedOverflow !== null) {
          replaySuppressed(capture.suppressedOverflow);
          capture.suppressedOverflow = null;
        }
        await this.flushAfterAgent(promptError);
      }

      const suppressed = capture.suppressedOverflow;
      if (suppressed === null) {
        break;
      }

      if (this.closing || this.turnAborted || eventLog.hasWriteError) {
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
      const window = this.contextWindow() ?? FALLBACK_CONTEXT_WINDOW;
      const eventsBefore = eventLog.events.length;

      const controller = new AbortController();
      this.recoveryAbortController = controller;
      try {
        await lifecycle.compactContext({
          mode: "overflow",
          liveMessages: messagesBefore as AgentMessage[],
          currentTokens: Math.max(window, tokensBefore) + 1,
          targetTailRatio:
            OVERFLOW_TARGET_TAIL_RATIOS[capture.attemptIndex] ?? 0,
          ignoreSeqs,
          signal: controller.signal,
        });
      } catch (err) {
        log.warn(err, "overflow recovery compaction failed: session=%s", sessionId);
      } finally {
        if (this.recoveryAbortController === controller) {
          this.recoveryAbortController = null;
        }
      }

      if (this.closing || this.turnAborted) {
        if (!eventLog.hasWriteError) {
          eventLog.append("turn/end", { reason: "aborted" });
        }
        if (!this.closing) {
          this.syncBufferFromLog();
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
        if (!this.closing) {
          this.syncBufferFromLog();
        }
        capture.suppressedOverflow = null;
        break;
      }

      if (suppressed.kind === "degraded" && suppressed.failedSeq !== undefined) {
        await eventLog.appendAndFlush("turn/retried", {
          abandonedSeqs: [suppressed.failedSeq],
        });
      }

      this.syncBufferFromLogWithHydration();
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

    await this.flushAfterAgent(undefined);
    await this.applyTurnEnd(capture.silentOverflow);
    await this.input.eventLog.flush();
  }

  private async flushAfterAgent(promptError: unknown): Promise<void> {
    if (promptError !== undefined) {
      try {
        await this.input.eventLog.flush();
      } catch (flushErr) {
        this.input.log.error(flushErr, "event log flush failed after agent error: %s", this.input.sessionId);
      }
      throw promptError;
    }
    await this.input.eventLog.flush();
  }

  private async applyTurnEnd(silentOverflow: boolean): Promise<void> {
    if (this.closing) return;
    const { agent, eventLog, lifecycle, log, sessionId } = this.input;
    if (silentOverflow && !this.turnAborted) {
      const eventsBeforeSilent = eventLog.events.length;
      const entries = deriveMessageEntries(eventLog.events);
      const currentTokens = readCurrentTokensFromEntries(
        entries,
        agent.state.messages,
        agent.state.systemPrompt,
        agent.state.tools,
      );
      const controller = new AbortController();
      this.recoveryAbortController = controller;
      try {
        await lifecycle.compactContext({
          mode: "overflow",
          liveMessages: agent.state.messages,
          currentTokens: Math.max(this.contextWindow() ?? FALLBACK_CONTEXT_WINDOW, currentTokens) + 1,
          signal: controller.signal,
        });
      } catch (err) {
        log.warn(err, "silent overflow compaction failed: session=%s", sessionId);
      } finally {
        if (this.recoveryAbortController === controller) {
          this.recoveryAbortController = null;
        }
      }
      if (eventLog.events.length !== eventsBeforeSilent) {
        this.syncBufferFromLog();
      }
    }
    const eventsBefore = eventLog.events.length;
    await lifecycle.finishTurn();
    if (eventLog.events.length !== eventsBefore) {
      this.syncBufferFromLog();
    }
  }

  private lastRetryableEvent(): SessionEvent {
    const lastEvent = [...this.input.eventLog.events]
      .reverse()
      .find((event) => event.type === "assistant/message");
    const lastBuffered = this.input.agent.state.messages[this.input.agent.state.messages.length - 1];
    if (
      !lastEvent ||
      lastEvent.type !== "assistant/message" ||
      !lastBuffered ||
      lastBuffered.role !== "assistant" ||
      (lastBuffered as { stopReason?: string }).stopReason !== "error"
    ) {
      throw new ValidationError(`Session "${this.input.sessionId}" has no failed assistant turn to retry`);
    }
    return lastEvent;
  }

  private async prepareUserMessage(message: string, attachments: ReadonlyArray<Attachment>) {
    const { project } = this.input;
    return prepareAttachmentUserMessage(
      message,
      attachments,
      project.rootPath,
      project.fsPort,
      this.input.contributions().attachmentProcessors,
    );
  }

  private async prepareRetryAttachmentHydration(abandonedSeq: number): Promise<{
    readonly full: UserMessageWithAttachments;
    readonly stripped: UserMessageWithAttachments;
    readonly attachments: ReadonlyArray<Attachment>;
  } | null> {
    const remaining = this.input.eventLog.events.filter((event) => event.seq !== abandonedSeq);
    const derived = deriveMessages(remaining);
    const tail = derived[derived.length - 1] as UserMessageWithAttachments | undefined;
    if (!tail || tail.role !== "user" || !Array.isArray(tail._attachments) || tail._attachments.length === 0) {
      return null;
    }
    const { project } = this.input;
    const hydrated = await hydrateUserMessageAttachments(
      tail,
      project.rootPath,
      project.fsPort,
      this.input.contributions().attachmentProcessors,
      (att, err) => {
        this.input.log.warn(
          err,
          "failed to hydrate attachment %s for retry in session %s; skipping",
          att.path,
          this.input.sessionId,
        );
      },
    );
    if (!hydrated) return null;
    return {
      full: hydrated,
      stripped: tail,
      attachments: tail._attachments,
    };
  }

  private beginTurn(): () => void {
    this.ensureNotBusy();
    let finish!: () => void;
    this.inFlight = true;
    this.turnAborted = false;
    this.activeHydration = null;
    this.recoveryAbortController = null;
    this.turnDone = new Promise<void>((resolve) => {
      finish = resolve;
    });
    return finish;
  }

  private settleTurn(
    finish: () => void,
    sanitizer: AttachmentSanitizer | null,
    unsubscribe: (() => void) | undefined,
    restoreSink: (() => void) | undefined,
  ): void {
    try {
      if (sanitizer) {
        const result = sanitizer.finalize(this.input.agent.state.messages);
        this.input.agent.state.messages = result.messages;
      }
    } finally {
      this.activeHydration = null;
      this.recoveryAbortController = null;
      unsubscribe?.();
      restoreSink?.();
      this.inFlight = false;
      finish();
    }
  }

  private ensureNotBusy(): void {
    if (this.closing) {
      throw new NotFoundError(`Session "${this.input.sessionId}" is not available`);
    }
    if (this.inFlight) {
      throw new ValidationError(`Session "${this.input.sessionId}" already has a turn in progress`);
    }
  }

  private ensureNotClosing(): void {
    if (this.closing) {
      throw new NotFoundError(`Session "${this.input.sessionId}" is not available`);
    }
  }
}
