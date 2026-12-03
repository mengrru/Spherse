import type { Agent, AgentEvent, AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type { Context } from "../../cordis.js";
import type { AgentProfile, SamplingParams, ThinkingLevel } from "../../types.js";
import { NotFoundError, ValidationError } from "../../errors.js";
import { loggerOf, type Logger } from "../../logger.js";
import { readCurrentTokens } from "../../utils/token-estimate.js";
import { logAgentEvent } from "../../bridge/agent-events.js";
import { buildAgentPrompt, constructAgent } from "../../bridge/agent-construction.js";
import { dispatchDelta, type DeltaStages } from "../../bridge/delta-pipeline.js";
import { composeStreamFn } from "../../bridge/stream.js";
import type { AccessService } from "../access/access-service.js";
import type { AgentsService } from "../agents/agents-service.js";
import type { ModelsService } from "../models/models-service.js";
import type { ProjectService } from "../project/project-service.js";
import type { SessionObserver } from "../sessions/cordis-events.js";
import { SessionEventLog } from "../sessions/event-log.js";
import type { SessionEvent, SendMessageMeta } from "../sessions/events.js";
import { collectAbandonedSeqs, deriveMessages, repairLog } from "../sessions/fold.js";
import type { RunConfigSource } from "../sessions/run-config.js";
import type { SessionControlEvent, TurnContextSnapshot } from "../sessions/types.js";
import { createAskGate } from "./ask-gate.js";
import { createApprovalGate } from "./approval-gate.js";
import { prepareAttachmentUserMessage, stripUserAttachments, type Attachment } from "./attachments/index.js";
import { createAttachmentSanitizer, type AttachmentSanitizer } from "./attachments/sanitizer.js";
import {
  collectContributions,
  EMPTY_TURN_HOOKS,
  type Contributions,
  type SessionAssemblyScope,
  type TurnHooks,
} from "./contributions.js";
import { SessionControlBus } from "./control-bus.js";
import { createModelResolver, type ModelResolver } from "./model-resolver.js";
import { computeTurnStats, type SessionStatus } from "./status.js";
import {
  retainLeadingSystem,
  updateLeadingSystemContent,
  withoutLeadingSystem,
} from "./system-message.js";

export type RunnerEventHandler = (event: AgentEvent | SessionControlEvent) => void;

export interface SessionRunnerDeps {
  readonly ctx: Context;
  readonly agentId: string;
  readonly sessionId: string;
  readonly agents: AgentsService;
  readonly project: ProjectService;
  readonly access: AccessService;
  readonly models: ModelsService;
  readonly runConfig: RunConfigSource;
  readonly observer: SessionObserver;
}

interface RunnerParts {
  readonly agent: Agent;
  readonly eventLog: SessionEventLog;
  readonly controlBus: SessionControlBus;
  readonly contributions: Contributions;
  readonly eventLogger: Logger;
  readonly log: Context["logger"];
}

function assemblyScopeOf(
  deps: SessionRunnerDeps,
  profile: AgentProfile,
  controlBus: SessionControlBus,
): SessionAssemblyScope {
  return {
    agentId: deps.agentId,
    sessionId: deps.sessionId,
    profile,
    approval: profile.yolo ? undefined : createApprovalGate(controlBus),
    ask: createAskGate(controlBus),
  };
}

export class SessionRunner {
  private readonly deps: SessionRunnerDeps;
  private readonly agent: Agent;
  private readonly eventLog: SessionEventLog;
  private readonly controlBus: SessionControlBus;
  private readonly eventLogger: Logger;
  private readonly log: Context["logger"];
  private readonly modelResolver: ModelResolver;
  private contributions: Contributions;
  private turnHooks: TurnHooks = EMPTY_TURN_HOOKS;
  private inFlight = false;
  private turnDone: Promise<void> = Promise.resolve();
  private pendingReload = false;
  private closing = false;
  private disposeTask: Promise<void> | null = null;

  private constructor(deps: SessionRunnerDeps, parts: RunnerParts) {
    this.deps = deps;
    this.agent = parts.agent;
    this.eventLog = parts.eventLog;
    this.controlBus = parts.controlBus;
    this.eventLogger = parts.eventLogger;
    this.log = parts.log;
    this.contributions = parts.contributions;
    this.modelResolver = createModelResolver(deps.models);
  }

  static async open(deps: SessionRunnerDeps): Promise<SessionRunner> {
    const store = deps.agents.get(deps.agentId);
    if (!store) throw new NotFoundError(`Agent profile "${deps.agentId}" not found`);
    const eventLogger = loggerOf(deps.ctx);
    const log = deps.ctx.logger;
    const eventLog = SessionEventLog.open(store.sessions, deps.sessionId, { onCommit: deps.observer.event });
    const repairs = repairLog(eventLog.events);
    eventLog.appendBatch(repairs.map((repair) => ({ type: repair.type, data: repair.data })));

    const profile = store.getProfile();
    const controlBus = new SessionControlBus();
    const contributions = await collectContributions(assemblyScopeOf(deps, profile, controlBus));
    const agent = await constructAgent({
      profile,
      sessionId: deps.sessionId,
      contributions,
      project: deps.project,
      access: deps.access,
      models: deps.models,
      runConfig: deps.runConfig,
      logger: eventLogger,
    });
    const runner = new SessionRunner(deps, { agent, eventLog, controlBus, contributions, eventLogger, log });
    if (eventLog.events.length > 0) {
      runner.syncBufferFromLog();
    }
    return runner;
  }

  getAgentId(): string {
    return this.deps.agentId;
  }

  get currentEvents(): readonly SessionEvent[] {
    return this.eventLog.events;
  }

  subscribeEvents(listener: (event: SessionEvent) => void): () => void {
    return this.eventLog.subscribe(listener);
  }

  markReloadPending(): void {
    this.pendingReload = true;
  }

  private subscribeAgentEvents(dispatch: (event: AgentEvent) => void): () => void {
    return this.agent.subscribe((event) => {
      if (
        (event.type === "message_start" || event.type === "message_update" || event.type === "message_end") &&
        (event.message as { role?: string } | undefined)?.role === "system"
      ) {
        return;
      }
      if (event.type === "agent_end" && event.messages.some((m) => m.role === "system")) {
        dispatch({
          ...event,
          messages: event.messages.filter((m) => m.role !== "system"),
        });
        return;
      }
      dispatch(event);
    });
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
      if (this.pendingReload) {
        this.pendingReload = false;
        await this.applyReload();
      }
      this.ensureModel();
      await this.turnHooks.beforeTurn?.(this.agent);

      sanitizer = createAttachmentSanitizer(attachments);
      const userMessage = await prepareAttachmentUserMessage(
        message,
        attachments,
        this.deps.project.rootPath,
        this.deps.project.fsPort,
        this.contributions.attachmentProcessors,
      );
      const sanitizedUserMessage = sanitizer ? stripUserAttachments(userMessage, attachments) : userMessage;
      this.ensureNotClosing();

      this.eventLog.appendBatch([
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

      const dispatch = this.createDispatch(sanitizer, onEvent);

      const previousSink = this.controlBus.swapEventSink(this.persistingControlSink(onEvent));
      restoreSink = () => this.controlBus.swapEventSink(previousSink);
      unsubscribe = this.subscribeAgentEvents(dispatch);

      await this.agent.prompt(userMessage);
      await this.applyAfterTurnHooks();
    } finally {
      this.settleTurn(finish, sanitizer, unsubscribe, restoreSink);
    }
  }

  async retryLastTurn(onEvent: RunnerEventHandler): Promise<void> {
    const finish = this.beginTurn();
    let unsubscribe: (() => void) | undefined;
    let restoreSink: (() => void) | undefined;
    try {
      if (this.pendingReload) {
        this.pendingReload = false;
        await this.applyReload();
      }
      const lastEvent = [...this.eventLog.events]
        .reverse()
        .find((event) => event.type === "assistant/message");
      const lastBuffered = this.agent.state.messages[this.agent.state.messages.length - 1];
      if (
        !lastEvent ||
        lastEvent.type !== "assistant/message" ||
        !lastBuffered ||
        lastBuffered.role !== "assistant" ||
        (lastBuffered as { stopReason?: string }).stopReason !== "error"
      ) {
        throw new ValidationError(
          `Session "${this.deps.sessionId}" has no failed assistant turn to retry`,
        );
      }

      this.ensureModel();
      await this.turnHooks.beforeTurn?.(this.agent);
      this.ensureNotClosing();
      this.eventLog.appendBatch([
        { type: "turn/retried", data: { abandonedSeqs: [lastEvent.seq] } },
        { type: "turn/start", data: {} },
      ]);
      this.syncBufferFromLog();

      const dispatch = this.createDispatch(null, onEvent);

      const previousSink = this.controlBus.swapEventSink(this.persistingControlSink(onEvent));
      restoreSink = () => this.controlBus.swapEventSink(previousSink);
      unsubscribe = this.subscribeAgentEvents(dispatch);

      await this.agent.continue();
      await this.applyAfterTurnHooks();
    } finally {
      this.settleTurn(finish, null, unsubscribe, restoreSink);
    }
  }

  async withdrawLastTurn(): Promise<number> {
    this.ensureNotBusy();
    const events = this.eventLog.events;
    const lastUserEvent = [...events]
      .reverse()
      .find((event) => event.type === "user/message");
    if (!lastUserEvent || collectAbandonedSeqs(events).has(lastUserEvent.seq)) {
      throw new ValidationError(
        `Session "${this.deps.sessionId}" has no user message to withdraw`,
      );
    }
    const lastCompaction = [...events]
      .reverse()
      .find((event) => event.type === "compaction/applied");
    if (lastCompaction && lastUserEvent.seq <= lastCompaction.data.anchorSeq) {
      throw new ValidationError(
        `Session "${this.deps.sessionId}" last turn is already compacted into a digest and cannot be withdrawn`,
      );
    }
    this.eventLog.append("turn/withdrawn", { seq: lastUserEvent.seq });
    this.syncBufferFromLog();
    return lastUserEvent.seq;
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
        const result = sanitizer.finalize(this.agent.state.messages);
        this.agent.state.messages = result.messages;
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
      throw new NotFoundError(`Session "${this.deps.sessionId}" is not available`);
    }
    if (this.inFlight) {
      throw new ValidationError(
        `Session "${this.deps.sessionId}" already has a turn in progress`,
      );
    }
  }

  private ensureNotClosing(): void {
    if (this.closing) {
      throw new NotFoundError(`Session "${this.deps.sessionId}" is not available`);
    }
  }

  abort(): void {
    try {
      this.controlBus.rejectAll("session aborted");
    } catch (err) {
      this.log.warn(err, "control bus cleanup during abort failed; agent abort still proceeds");
    }
    this.agent.abort();
  }

  dispose(): Promise<void> {
    this.disposeTask ??= this.runDispose();
    return this.disposeTask;
  }

  private async runDispose(): Promise<void> {
    this.closing = true;
    this.abort();
    await this.turnDone;
    this.deps.observer.closed();
    this.controlBus.setEventSink(null);
  }

  resolveControlRequest(requestId: string, decision: unknown): void {
    this.controlBus.resolve(requestId, decision);
  }

  getTurnContext(): TurnContextSnapshot {
    const raw = structuredClone(this.agent.state.messages);
    const converted = this.agent.convertToLlm(raw);
    let llmMessages: AgentMessage[];
    if (Array.isArray(converted)) {
      llmMessages = converted as AgentMessage[];
    } else {
      this.log.warn("convertToLlm returned a promise; turn context falls back to raw buffer");
      llmMessages = raw;
    }
    for (const transform of this.contributions.previewTransforms) {
      llmMessages = transform(llmMessages);
    }
    return {
      sessionId: this.deps.sessionId,
      capturedAt: new Date().toISOString(),
      systemPrompt: this.agent.state.systemPrompt,
      messages: llmMessages,
      tools: this.agent.state.tools.map((tool: AgentTool) => ({
        name: tool.name,
        description: tool.description ?? "",
        parameters: structuredClone(tool.parameters),
      })),
    };
  }

  isBusy(): boolean {
    return this.inFlight;
  }

  getStatus(): SessionStatus {
    const messages = withoutLeadingSystem(this.agent.state.messages);
    return {
      currentTokens: readCurrentTokens(messages, this.agent.state.systemPrompt),
      contextWindowLimit:
        (this.agent.state.model as { contextWindow?: number } | undefined)?.contextWindow ?? null,
      ...computeTurnStats(messages),
    };
  }

  applyDefaultModel(globalDefaultModel: string | undefined): void {
    const profile = this.profileOf();
    if (!profile) return;
    const resolved = this.modelResolver.resolveFor(profile, globalDefaultModel);
    if (!resolved) return;
    const current = this.agent.state.model;
    if (current?.id !== resolved.id || current?.provider !== resolved.provider) {
      this.agent.state.model = resolved;
    }
  }

  applySampling(sampling: SamplingParams | undefined): void {
    const profile = this.profileOf();
    if (!profile) return;
    this.agent.streamFunction = composeStreamFn(
      this.deps.models,
      sampling,
      this.contributions.streamDecorators,
    );
  }

  applyThinkingLevel(thinkingLevel: ThinkingLevel | undefined): void {
    const profile = this.profileOf();
    const next = profile?.thinkingLevel ?? thinkingLevel ?? "medium";
    if (this.agent.state.thinkingLevel !== next) {
      this.agent.state.thinkingLevel = next;
    }
  }

  private profileOf(): AgentProfile | null {
    return this.deps.agents.get(this.deps.agentId)?.getProfile() ?? null;
  }

  async applyReload(): Promise<void> {
    const store = this.deps.agents.get(this.deps.agentId);
    if (!store) return;
    try {
      const profile = store.getProfile();
      const contributions = await collectContributions(assemblyScopeOf(this.deps, profile, this.controlBus));
      const { systemPrompt, tools } = await buildAgentPrompt({
        profile,
        sessionId: this.deps.sessionId,
        contributions,
        project: this.deps.project,
        access: this.deps.access,
      });
      this.contributions = contributions;
      updateLeadingSystemContent(this.agent, () => systemPrompt);
      this.agent.state.tools = tools;
      this.applyDefaultModel(this.deps.runConfig.current().defaultModel);
      this.applyThinkingLevel(this.deps.runConfig.current().thinkingLevel);
      this.agent.streamFunction = composeStreamFn(
        this.deps.models,
        this.deps.runConfig.current().sampling,
        contributions.streamDecorators,
      );
      this.turnHooks.onReload?.();
      this.log.info("agent config reloaded for live session: %s", this.deps.sessionId);
    } catch (err) {
      this.log.warn(err, "agent config reload failed, keeping previous config");
    }
  }

  private async applyAfterTurnHooks(): Promise<void> {
    if (!this.turnHooks.afterTurn) return;
    const eventsBefore = this.eventLog.events.length;
    await this.turnHooks.afterTurn(this.agent, this.eventLog);
    if (this.eventLog.events.length !== eventsBefore) {
      this.syncBufferFromLog();
    }
  }

  private createDispatch(
    sanitizer: AttachmentSanitizer | null,
    onEvent: RunnerEventHandler,
  ): (event: AgentEvent) => void {
    const stages: DeltaStages = {
      log: (event) => logAgentEvent(this.eventLogger, event),
      sanitize: sanitizer ? sanitizer.transform : (event) => event,
      persist: (event) => this.persistAgentEvent(event),
    };
    return (event) => dispatchDelta(event, stages, onEvent);
  }

  private persistingControlSink(onEvent: RunnerEventHandler): RunnerEventHandler {
    const notify = (event: AgentEvent | SessionControlEvent): void => {
      try {
        onEvent(event);
      } catch (err) {
        this.log.warn(err, "control event notification failed after commit: %s", event.type);
      }
    };
    return (event) => {
      if (event.type !== "control_request" && event.type !== "control_resolved") {
        notify(event);
        return;
      }
      if (event.type === "control_request") {
        const persisted = this.eventLog.append("control/requested", {
          requestId: event.requestId,
          kind: event.kind,
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args: event.args,
        });
        notify({ ...event, seq: persisted.seq });
        return;
      }
      const persisted = this.eventLog.append("control/resolved", {
        requestId: event.requestId,
        kind: event.kind,
        ...(event.kind === "approval"
          ? { approved: event.approved, ...(event.reason !== undefined ? { reason: event.reason } : {}) }
          : {}),
        ...(event.kind === "question"
          ? { ...(event.answer !== undefined ? { answer: event.answer } : {}), timedOut: event.timedOut }
          : {}),
        ...(event.aborted !== undefined ? { aborted: event.aborted } : {}),
      });
      notify({ ...event, seq: persisted.seq });
    };
  }

  private persistAgentEvent(event: AgentEvent): void {
    if (event.type === "message_end") {
      this.appendMessageEvent(event.message);
    } else if (event.type === "agent_end") {
      const lastMessage = [...event.messages]
        .reverse()
        .find((message) => message.role === "assistant") as
        | { stopReason?: string }
        | undefined;
      this.eventLog.append("turn/end", {
        reason:
          lastMessage?.stopReason === "error"
            ? "error"
            : lastMessage?.stopReason === "aborted"
              ? "aborted"
              : "completed",
      });
    }
  }

  private appendMessageEvent(message: unknown): void {
    const role = (message as { role?: string }).role;
    if (role === "assistant") {
      this.eventLog.append("assistant/message", { message: message as never });
    } else if (role === "toolResult") {
      this.eventLog.append("tool/result", { message: message as never });
    }
  }

  private syncBufferFromLog(): void {
    this.agent.state.messages = retainLeadingSystem(
      this.agent.state.messages,
      deriveMessages(this.eventLog.events),
    );
  }

  private ensureModel(): void {
    const profile = this.profileOf();
    if (!profile) throw new NotFoundError(`Agent "${this.deps.agentId}" not found`);
    this.agent.state.model = this.modelResolver.resolveOrThrow(
      profile,
      this.deps.runConfig.current().defaultModel,
    );
  }
}
