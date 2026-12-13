import type { Agent, AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type { Context } from "../../cordis.js";
import type { Logger } from "../../logger.js";
import { NotFoundError, ValidationError } from "../../errors.js";
import { readCurrentTokens } from "../../utils/token-estimate.js";
import type { ProjectService } from "../project/project-service.js";
import type { SessionEventLog } from "../sessions/event-log.js";
import type { SessionEvent, SendMessageMeta } from "../sessions/events.js";
import { collectAbandonedSeqs, deriveMessages } from "../sessions/fold.js";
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
import { computeTurnStats, type SessionStatus } from "./status.js";
import { retainLeadingSystem, withoutLeadingSystem } from "./system-message.js";
import { createAgentDispatch, persistingControlSink, type RunnerEventHandler } from "./turn-events.js";

export type { RunnerEventHandler } from "./turn-events.js";
export type { SendMessageMeta } from "../sessions/events.js";

export interface TurnLifecycle {
  resolvePendingReload(): Promise<void>;
  prepareTurn(): Promise<void>;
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

export class TurnRunner {
  private readonly input: TurnRunnerInput;
  private inFlight = false;
  private turnDone: Promise<void> = Promise.resolve();
  private closing = false;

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
      sanitizer = createAttachmentSanitizer(attachments);
      const userMessage = await this.prepareUserMessage(message, attachments);
      const sanitizedUserMessage = sanitizer ? stripUserAttachments(userMessage, attachments) : userMessage;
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
      const wired = this.wireEvents(sanitizer, onEvent);
      unsubscribe = wired.unsubscribe;
      restoreSink = wired.restore;

      let promptError: unknown;
      try {
        await this.input.agent.prompt(userMessage);
      } catch (err) {
        promptError = err;
      }
      await this.flushAfterAgent(promptError);
      await this.applyTurnEnd();
      await this.input.eventLog.flush();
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
      this.syncBufferFromLog();
      if (retryHydration) {
        const currentMessages = this.input.agent.state.messages;
        if (currentMessages[currentMessages.length - 1] === retryHydration.stripped) {
          this.input.agent.state.messages = [
            ...currentMessages.slice(0, -1),
            retryHydration.full as AgentMessage,
          ];
          sanitizer = createAttachmentSanitizer(retryHydration.attachments, {
            full: retryHydration.full,
            stripped: retryHydration.stripped,
          });
        }
      }
      const wired = this.wireEvents(sanitizer, onEvent);
      unsubscribe = wired.unsubscribe;
      restoreSink = wired.restore;

      let promptError: unknown;
      try {
        await this.input.agent.continue();
      } catch (err) {
        promptError = err;
      }
      await this.flushAfterAgent(promptError);
      await this.applyTurnEnd();
      await this.input.eventLog.flush();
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
    try {
      this.input.controlBus.rejectAll("session aborted");
    } catch (err) {
      this.input.log.warn(err, "control bus cleanup during abort failed; agent abort still proceeds");
    }
    this.input.agent.abort();
  }

  getStatus(): SessionStatus {
    const { agent } = this.input;
    const messages = withoutLeadingSystem(agent.state.messages);
    return {
      currentTokens: readCurrentTokens(messages, agent.state.systemPrompt),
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
      tools: agent.state.tools.map((tool: AgentTool<any>) => ({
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

  private wireEvents(
    sanitizer: AttachmentSanitizer | null,
    onEvent: RunnerEventHandler,
  ): { unsubscribe: () => void; restore: () => void } {
    const { agent, eventLog, controlBus, eventLogger } = this.input;
    const unsubscribe = createAgentDispatch(agent, { eventLogger, eventLog, sanitizer, onEvent });
    const previousSink = controlBus.swapEventSink(persistingControlSink(eventLog, onEvent, this.input.log));
    return { unsubscribe, restore: () => controlBus.swapEventSink(previousSink) };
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

  private async applyTurnEnd(): Promise<void> {
    if (this.closing) return;
    const eventsBefore = this.input.eventLog.events.length;
    await this.input.lifecycle.finishTurn();
    if (this.input.eventLog.events.length !== eventsBefore) {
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
      unsubscribe?.();
      restoreSink?.();
    } finally {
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
