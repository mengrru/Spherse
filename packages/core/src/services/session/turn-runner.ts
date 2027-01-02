import type {
  Agent,
  AgentEvent,
  AgentMessage,
  AgentRequestUpdate,
  PrepareRequestContext,
} from "@earendil-works/pi-agent-core";
import { getCurrentSystemMessage, type Message } from "@earendil-works/pi-ai";
import type { Context } from "../../cordis.js";
import type { Logger } from "../../logger.js";
import { NotFoundError, ValidationError } from "../../errors.js";
import { logAgentEvent } from "../../bridge/agent-events.js";
import { dispatchDelta, type DeltaStages } from "../../bridge/delta-pipeline.js";
import {
  estimateTokens,
  FALLBACK_CONTEXT_WINDOW,
  PRE_TURN_COMPACT_RATIO,
  readCurrentTokens,
  readCurrentTokensFromEntries,
} from "../../utils/token-estimate.js";
import type { ProjectService } from "../project/project-service.js";
import type { SessionEventLog } from "../sessions/event-log.js";
import type { SessionEvent, SendMessageMeta } from "../sessions/events.js";
import {
  collectAbandonedSeqs,
  deriveMessageEntries,
  deriveMessages,
  type DerivedMessageEntry,
} from "../sessions/fold.js";
import type { TurnContextSnapshot } from "../sessions/types.js";
import { MAX_ATTACHMENTS_PER_MESSAGE } from "../project/attachments.js";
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
import {
  MAX_OVERFLOW_RECOVERIES,
  OVERFLOW_TARGET_TAIL_RATIOS,
  OverflowEventGate,
} from "./overflow-recovery.js";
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
export { MAX_OVERFLOW_RECOVERIES, PRE_TURN_COMPACT_RATIO };

export interface CompactContextInput {
  readonly mode: CompactionMode;
  readonly entries: readonly DerivedMessageEntry[];
  readonly currentTokens: number;
  readonly targetTailRatio?: number;
  readonly ignoreSeqs?: ReadonlySet<number>;
  readonly signal?: AbortSignal;
}

export interface TurnLifecycle {
  resolvePendingReload(): Promise<void>;
  prepareTurn(): Promise<void>;
  compactContext(input: CompactContextInput): Promise<void>;
  finishTurn(entries?: readonly DerivedMessageEntry[]): Promise<void>;
  afterTurnSettled?(): void;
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

function userMessageHasImageBlock(message: UserMessageWithAttachments): boolean {
  return (
    Array.isArray(message.content) &&
    message.content.some((block) => block.type === "image")
  );
}

export class TurnRunner {
  private readonly input: TurnRunnerInput;
  private inFlight = false;
  private turnDone: Promise<void> = Promise.resolve();
  private closing = false;
  private turnAborted = false;
  private activeHydration: ActiveHydration | null = null;
  private activeSanitizer: AttachmentSanitizer | null = null;
  private activeTurnModel: { readonly input?: readonly string[] } | undefined = undefined;
  private recoveryAbortController: AbortController | null = null;

  constructor(input: TurnRunnerInput) {
    this.input = input;
  }

  activeModel(): { readonly input?: readonly string[] } | undefined {
    return this.activeTurnModel;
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
    if (request.model) {
      this.activeTurnModel = request.model as { readonly input?: readonly string[] };
    }
    if (this.closing || this.turnAborted || signal?.aborted) return undefined;

    const { agent, eventLog } = this.input;
    const window = this.contextWindow() ?? FALLBACK_CONTEXT_WINDOW;
    const entries = deriveMessageEntries(eventLog.events);
    const currentTokens = readCurrentTokensFromEntries(
      entries,
      request.context.messages,
      agent.state.systemPrompt,
      agent.state.tools,
    );

    if (currentTokens <= window * PRE_TURN_COMPACT_RATIO) {
      return undefined;
    }

    const applied = await this.runCompactionAttempt(
      {
        mode: "pre-turn",
        entries,
        currentTokens,
      },
      {
        externalSignal: signal,
        failureMessage: "pre-turn compaction failed, proceeding with current context: session=%s",
      },
    );
    if (!applied) return undefined;

    const nextMessages = this.syncBufferFromEntries(deriveMessageEntries(eventLog.events), {
      hydrate: true,
      hydrateToolResults: true,
      sourceMessages: request.context.messages,
    });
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
    if (message.trim().length === 0 && attachments.length === 0) {
      throw new ValidationError("Message content or attachments are required");
    }
    if (attachments.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      throw new ValidationError(`Too many attachments (max ${MAX_ATTACHMENTS_PER_MESSAGE})`);
    }
    const finish = this.beginTurn();
    let sanitizer: AttachmentSanitizer | null = null;
    try {
      await this.input.lifecycle.resolvePendingReload();
      await this.input.lifecycle.prepareTurn();
      this.activeTurnModel = this.input.agent.state.model as
        | { readonly input?: readonly string[] }
        | undefined;
      const userMessage = await this.prepareUserMessage(message, attachments);
      const hasInlineImage = attachments.length > 0 && userMessageHasImageBlock(userMessage);
      const persistedUserMessage = hasInlineImage
        ? stripUserAttachments(userMessage, attachments)
        : userMessage;
      if (hasInlineImage) {
        sanitizer = createAttachmentSanitizer(attachments, {
          full: userMessage,
          stripped: persistedUserMessage as UserMessageWithAttachments,
        });
        this.activeHydration = {
          full: userMessage as AgentMessage,
          stripped: persistedUserMessage as AgentMessage,
        };
      } else {
        sanitizer = createAttachmentSanitizer();
      }
      this.activeSanitizer = sanitizer;
      this.ensureNotClosing();
      await this.input.eventLog.appendBatchAndFlush([
        {
          type: "user/message",
          data: {
            message: persistedUserMessage as never,
            ...(meta?.source !== undefined ? { source: meta.source } : {}),
            ...(meta?.triggerName !== undefined ? { triggerName: meta.triggerName } : {}),
          },
        },
        { type: "turn/start", data: {} },
      ]);
      await this.executeWithRecovery(sanitizer, onEvent, () => this.input.agent.prompt(userMessage));
    } finally {
      this.settleTurn(finish, sanitizer);
    }
  }

  async retryLastTurn(onEvent: RunnerEventHandler): Promise<void> {
    const finish = this.beginTurn();
    let sanitizer: AttachmentSanitizer | null = null;
    try {
      await this.input.lifecycle.resolvePendingReload();
      const lastEvent = this.lastRetryableEvent();
      await this.input.lifecycle.prepareTurn();
      this.activeTurnModel = this.input.agent.state.model as
        | { readonly input?: readonly string[] }
        | undefined;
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
      } else {
        sanitizer = createAttachmentSanitizer();
      }
      this.activeSanitizer = sanitizer;
      this.syncBufferFromLogWithHydration();
      await this.executeWithRecovery(sanitizer, onEvent, () => this.input.agent.continue());
    } finally {
      this.settleTurn(finish, sanitizer);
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
    this.syncBufferFromEntries(deriveMessageEntries(this.input.eventLog.events));
  }

  private async executeWithRecovery(
    sanitizer: AttachmentSanitizer | null,
    onEvent: RunnerEventHandler,
    runInitial: () => Promise<void>,
  ): Promise<void> {
    const { agent, eventLog, controlBus, eventLogger, log, sessionId } = this.input;
    const pipeline: DeltaStages = {
      log: (event) => logAgentEvent(eventLogger, event),
      sanitize: sanitizer ? sanitizer.transform : (event) => event,
      persist: (event) => persistAgentEvent(eventLog, event),
    };
    const emitThroughPipeline = (event: AgentEvent): void => {
      dispatchDelta(event, pipeline, onEvent);
    };
    const gate = new OverflowEventGate({
      emit: emitThroughPipeline,
      contextWindow: () => this.contextWindow(),
      canRecover: () => !this.closing && !this.turnAborted && !eventLog.hasWriteError,
      lastLoggedAssistantSeq: () => {
        const lastLogged = eventLog.events[eventLog.events.length - 1];
        return lastLogged?.type === "assistant/message" ? lastLogged.seq : undefined;
      },
    });
    const unsubscribe = subscribeAgentEvents(agent, (event) => gate.handleEvent(event));
    const previousSink = controlBus.swapEventSink(persistingControlSink(eventLog, onEvent, log));

    try {
      while (true) {
        let promptError: unknown;
        try {
          if (gate.attemptIndex === 0) {
            await runInitial();
          } else {
            await agent.continue();
          }
        } catch (err) {
          promptError = err;
        }

        if (promptError !== undefined) {
          const pending = gate.consumeSuppressed();
          if (pending !== null) {
            gate.replay(pending);
          }
          await this.flushAfterAgent(promptError);
        }

        const suppressed = gate.consumeSuppressed();
        if (suppressed === null) {
          break;
        }

        if (this.closing || this.turnAborted || eventLog.hasWriteError) {
          gate.replay(suppressed);
          break;
        }

        const ignoreSeqs =
          suppressed.failedSeq !== undefined ? new Set([suppressed.failedSeq]) : undefined;
        const entriesBefore = deriveMessageEntries(eventLog.events).filter(
          (entry) => !ignoreSeqs?.has(entry.seq),
        );
        const tokensBefore = estimateTokens(
          entriesBefore.map((entry) => entry.message as Message),
        );
        const window = this.contextWindow() ?? FALLBACK_CONTEXT_WINDOW;

        const compacted = await this.runCompactionAttempt(
          {
            mode: "overflow",
            entries: entriesBefore,
            currentTokens: Math.max(window, tokensBefore) + 1,
            targetTailRatio: OVERFLOW_TARGET_TAIL_RATIOS[gate.attemptIndex] ?? 0,
            ignoreSeqs,
          },
          {
            trackRecoveryAbort: true,
            failureMessage: "overflow recovery compaction failed: session=%s",
          },
        );

        if (this.closing || this.turnAborted) {
          if (!eventLog.hasWriteError) {
            eventLog.append("turn/end", { reason: "aborted" });
          }
          if (!this.closing) {
            this.syncBufferFromLog();
          }
          onEvent({ type: "agent_end", messages: [] });
          break;
        }

        const entriesAfter = compacted
          ? deriveMessageEntries(eventLog.events).filter(
              (entry) => !ignoreSeqs?.has(entry.seq),
            )
          : [];
        const messagesAfter = entriesAfter.map((entry) => entry.message as Message);
        const tokensAfter = compacted ? estimateTokens(messagesAfter) : tokensBefore;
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
            gate.attemptIndex + 1,
          );
          gate.replay(suppressed);
          if (!this.closing) {
            this.syncBufferFromLog();
          }
          break;
        }

        if (suppressed.kind === "degraded" && suppressed.failedSeq !== undefined) {
          await eventLog.appendAndFlush("turn/retried", {
            abandonedSeqs: [suppressed.failedSeq],
          });
        }

        this.syncBufferFromEntries(entriesAfter, { hydrate: true });
        gate.advanceAttempt();
        log.info(
          "context overflow recovered via compaction, continuing turn: session=%s attempt=%d tokensBefore=%d tokensAfter=%d",
          sessionId,
          gate.attemptIndex,
          tokensBefore,
          tokensAfter,
        );
      }

      await this.flushAfterAgent(undefined);
    } finally {
      unsubscribe();
      controlBus.swapEventSink(previousSink);
    }

    this.finalizeActiveMedia(sanitizer);
    await this.applyTurnEnd(gate.silentOverflow);
    await eventLog.flush();
  }

  private async runCompactionAttempt(
    input: Omit<CompactContextInput, "signal">,
    options: (
      | { readonly externalSignal?: AbortSignal; readonly trackRecoveryAbort?: false }
      | { readonly externalSignal?: never; readonly trackRecoveryAbort: true }
    ) & { readonly failureMessage: string },
  ): Promise<boolean> {
    const { eventLog, lifecycle, log, sessionId } = this.input;
    const eventsBefore = eventLog.events.length;
    let controller: AbortController | null = null;
    if (options.trackRecoveryAbort) {
      controller = new AbortController();
      this.recoveryAbortController = controller;
    }
    try {
      await lifecycle.compactContext({
        ...input,
        ...(controller
          ? { signal: controller.signal }
          : options.externalSignal !== undefined
            ? { signal: options.externalSignal }
            : {}),
      });
    } catch (err) {
      log.warn(err, options.failureMessage, sessionId);
      return false;
    } finally {
      if (controller && this.recoveryAbortController === controller) {
        this.recoveryAbortController = null;
      }
    }
    return (
      eventLog.events.length > eventsBefore &&
      eventLog.events
        .slice(eventsBefore)
        .some((event) => event.type === "compaction/applied")
    );
  }

  private syncBufferFromLogWithHydration(): void {
    this.syncBufferFromEntries(deriveMessageEntries(this.input.eventLog.events), { hydrate: true });
  }

  private syncBufferFromEntries(
    entries: readonly DerivedMessageEntry[],
    options?: {
      readonly hydrate?: boolean;
      readonly hydrateToolResults?: boolean;
      readonly sourceMessages?: readonly AgentMessage[];
    },
  ): AgentMessage[] {
    const { agent } = this.input;
    const messages = entries.map((entry) => entry.message);
    const derived = options?.hydrate
      ? this.applyActiveHydration(messages, options.hydrateToolResults === true)
      : messages;
    const source = options?.sourceMessages ?? agent.state.messages;
    const systemMessage = getCurrentSystemMessage(source as Message[]);
    const nextMessages = systemMessage
      ? [systemMessage as AgentMessage, ...derived]
      : retainLeadingSystem(source, derived);
    agent.state.messages = nextMessages;
    return nextMessages;
  }

  private applyActiveHydration(
    messages: readonly AgentMessage[],
    hydrateToolResults: boolean,
  ): AgentMessage[] {
    const hydration = this.activeHydration;
    const sanitizer = hydrateToolResults ? this.activeSanitizer : null;
    if (!hydration && !sanitizer) return [...messages];
    return messages.map((msg) => {
      if (hydration && msg === hydration.stripped) return hydration.full;
      if (sanitizer) return sanitizer.hydrateToolResult(msg);
      return msg;
    });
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
    const { agent, eventLog, lifecycle } = this.input;
    let entries: DerivedMessageEntry[] | undefined;
    if (silentOverflow && !this.turnAborted) {
      entries = deriveMessageEntries(eventLog.events);
      const currentTokens = readCurrentTokensFromEntries(
        entries,
        agent.state.messages,
        agent.state.systemPrompt,
        agent.state.tools,
      );
      const applied = await this.runCompactionAttempt(
        {
          mode: "overflow",
          entries,
          currentTokens:
            Math.max(this.contextWindow() ?? FALLBACK_CONTEXT_WINDOW, currentTokens) + 1,
        },
        {
          trackRecoveryAbort: true,
          failureMessage: "silent overflow compaction failed: session=%s",
        },
      );
      if (this.closing) return;
      if (!applied && this.turnAborted) return;
      if (applied) {
        entries = deriveMessageEntries(eventLog.events);
        this.syncBufferFromEntries(entries);
      }
    }
    const eventsBefore = eventLog.events.length;
    await lifecycle.finishTurn(entries);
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
    this.activeSanitizer = null;
    this.activeTurnModel = undefined;
    this.recoveryAbortController = null;
    this.turnDone = new Promise<void>((resolve) => {
      finish = resolve;
    });
    return finish;
  }

  private finalizeActiveMedia(sanitizer: AttachmentSanitizer | null): void {
    if (!sanitizer) return;
    const result = sanitizer.finalize(this.input.agent.state.messages);
    this.input.agent.state.messages = result.messages;
  }

  private settleTurn(finish: () => void, sanitizer: AttachmentSanitizer | null): void {
    try {
      this.finalizeActiveMedia(sanitizer);
    } finally {
      this.activeHydration = null;
      this.activeSanitizer = null;
      this.activeTurnModel = undefined;
      this.recoveryAbortController = null;
      this.inFlight = false;
      if (!this.closing) {
        try {
          this.input.lifecycle.afterTurnSettled?.();
        } catch (err) {
          this.input.log.warn(err, "afterTurnSettled failed: session=%s", this.input.sessionId);
        }
      }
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
