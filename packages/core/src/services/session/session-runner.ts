import type { Agent } from "@earendil-works/pi-agent-core";
import type { Context } from "../../cordis.js";
import type { AgentProfile, SamplingParams, ThinkingLevel } from "../../types.js";
import { NotFoundError } from "../../errors.js";
import { loggerOf, type Logger } from "../../logger.js";
import {
  estimateTokens,
  estimateToolsTokens,
  readCurrentTokensFromEntries,
} from "../../utils/token-estimate.js";
import { settleWithin } from "../../utils/settle-within.js";
import { constructAgent, releaseSessionResources, wireToolHooks } from "../../bridge/agent-construction.js";
import { createSummarizer, type Summarizer } from "../../bridge/summarize.js";
import type { AccessService } from "../access/access-service.js";
import type { AgentsService } from "../agents/agents-service.js";
import type { ModelsService } from "../models/models-service.js";
import type { ProjectService } from "../project/project-service.js";
import type { SessionObserver } from "../sessions/cordis-events.js";
import { SessionEventLog } from "../sessions/event-log.js";
import type { SessionEvent } from "../sessions/events.js";
import { deriveMessageEntries, repairLog, type DerivedMessageEntry } from "../sessions/fold.js";
import type { RunConfigSource } from "../sessions/run-config.js";
import type { SessionsService } from "../sessions/sessions-service.js";
import type { TurnContextSnapshot } from "../sessions/types.js";
import { AgentConfig } from "./agent-config.js";
import { createModelResolver } from "./model-resolver.js";
import {
  assembleSession,
  composeSessionStream,
  createSessionScope,
  type AssemblyInput,
  type ScopedSession,
  type SessionStream,
} from "./assembly.js";
import type { Attachment } from "./attachments/index.js";
import type { Contributions } from "./contributions.js";
import { SessionControlBus } from "./control-bus.js";
import { SessionEvents } from "./dispatch.js";
import type { CompactionRequest, SessionScope, TurnEnd, TurnStart } from "./events.js";
import type { SessionStatus } from "./status.js";
import { updateLeadingSystemContent } from "./system-message.js";
import { guardToolResult } from "./tool-output-guard.js";
import { ContextRegions, ToolNamespaces } from "./turn.js";
import {
  TurnRunner,
  type CompactContextInput,
  type RunnerEventHandler,
  type SendMessageMeta,
} from "./turn-runner.js";

export type { RunnerEventHandler } from "./turn-runner.js";

export const SESSION_DRAIN_TIMEOUT_MS = 10_000;

export interface SessionRunnerDeps {
  readonly ctx: Context;
  readonly agentId: string;
  readonly sessionId: string;
  readonly sessions: SessionsService;
  readonly agents: AgentsService;
  readonly project: ProjectService;
  readonly access: AccessService;
  readonly models: ModelsService;
  readonly runConfig: RunConfigSource;
  readonly observer: SessionObserver;
}

interface ScopeSlot {
  scope: SessionScope;
}

interface RunnerParts {
  readonly agent: Agent;
  readonly eventLog: SessionEventLog;
  readonly controlBus: SessionControlBus;
  readonly live: ScopeSlot;
  readonly contributions: Contributions;
  readonly systemPrompt: string;
  readonly stream: SessionStream;
  readonly eventLogger: Logger;
}

export class SessionRunner {
  private readonly deps: SessionRunnerDeps;
  private readonly agent: Agent;
  private readonly turns: TurnRunner;
  private readonly eventLog: SessionEventLog;
  private readonly controlBus: SessionControlBus;
  private readonly log: Context["logger"];
  private readonly config: AgentConfig;
  private readonly namespaces: ToolNamespaces;
  private readonly regions = new ContextRegions();
  private readonly summarizer: Summarizer;
  private readonly events: SessionEvents;
  private contributions: Contributions;
  private live: ScopeSlot;
  private systemPrompt: string;
  private pendingReload = false;
  private disposeTask: Promise<void> | null = null;

  private constructor(deps: SessionRunnerDeps, parts: RunnerParts) {
    this.deps = deps;
    this.agent = parts.agent;
    this.eventLog = parts.eventLog;
    this.controlBus = parts.controlBus;
    this.log = deps.ctx.logger;
    this.contributions = parts.contributions;
    this.live = parts.live;
    this.systemPrompt = parts.systemPrompt;
    this.config = new AgentConfig(this.agent, {
      agentId: deps.agentId,
      agents: deps.agents,
      models: deps.models,
      runConfig: deps.runConfig,
    });
    this.config.adoptStream(parts.stream);
    this.events = new SessionEvents(deps.ctx, deps.sessions, this.log);
    this.namespaces = new ToolNamespaces((tools) => {
      this.agent.state.tools = tools;
    });
    this.namespaces.reset(parts.contributions.tools);
    this.turns = new TurnRunner({
      agent: this.agent,
      eventLog: parts.eventLog,
      controlBus: parts.controlBus,
      project: deps.project,
      sessionId: deps.sessionId,
      lifecycle: {
        resolvePendingReload: () => this.resolvePendingReload(),
        prepareTurn: () => this.prepareTurn(),
        compactContext: (input) => this.compactContext(input),
        finishTurn: (entries) => this.finishTurn(entries),
        afterTurnSettled: () => this.applyDefaultModel(this.deps.runConfig.current().defaultModel),
      },
      contributions: () => this.contributions,
      log: this.log,
      eventLogger: parts.eventLogger,
    });
    this.agent.prepareRequest = (request, signal) => this.turns.prepareRequest(request, signal);
    wireToolHooks(
      this.agent,
      {
        beforeToolCall: (call) => this.events.toolBefore(this.live.scope, call),
        guardToolResult: (result) =>
          guardToolResult({
            toolName: result.toolName,
            toolCallId: result.toolCallId,
            result: result.result,
            sessionId: deps.sessionId,
            projectRoot: deps.project.rootPath,
            fsPort: deps.project.fsPort,
            log: this.log,
          }),
        afterToolCall: (result) => this.events.toolAfter(this.live.scope, result),
      },
      parts.eventLogger,
    );
    this.summarizer = createSummarizer({
      agent: this.agent,
      model: () => this.agent.state.model,
      baseStreamFn: () => this.config.baseStream,
      sessionId: deps.sessionId,
      log: this.log,
    });
  }

  static async open(deps: SessionRunnerDeps): Promise<SessionRunner> {
    const store = deps.agents.get(deps.agentId);
    if (!store) throw new NotFoundError(`Agent profile "${deps.agentId}" not found`);
    const profile = store.getProfile();
    const controlBus = new SessionControlBus();
    const scoped = createSessionScope({ agentId: deps.agentId, sessionId: deps.sessionId, profile, controlBus });
    const initialModel = createModelResolver(deps.models).resolveFor(
      profile,
      deps.runConfig.current().defaultModel,
    );
    scoped.bindModel(() => initialModel);
    const live: ScopeSlot = { scope: scoped.scope };
    let abortRunner: (() => void) | null = null;
    const eventLog = await SessionEventLog.open(store.sessions, deps.sessionId, {
      onCommit: (event) => deps.observer.event(live.scope, event),
      onPersistError: (err) => {
        deps.ctx.logger.error(err, "session event persist failed, aborting active turn: %s", deps.sessionId);
        abortRunner?.();
      },
    });
    const repairs = repairLog(eventLog.events);
    await eventLog.appendBatchAndFlush(repairs.map((repair) => ({ type: repair.type, data: repair.data })));

    const assembled = await assembleSession(assemblyInput(deps, scoped, profile, deps.ctx.logger));
    const stream = composeSessionStream(deps.models, deps.runConfig.current().sampling, assembled.contributions);
    const eventLogger = loggerOf(deps.ctx);
    const agent = await constructAgent({
      profile,
      sessionId: deps.sessionId,
      systemPrompt: assembled.systemPrompt,
      tools: assembled.tools,
      contextProjectors: assembled.contributions.contextProjectors,
      streamFn: stream.decorated,
      models: deps.models,
      runConfig: deps.runConfig,
      logger: eventLogger,
    });
    const runner = new SessionRunner(deps, {
      agent,
      eventLog,
      controlBus,
      live,
      contributions: assembled.contributions,
      systemPrompt: assembled.systemPrompt,
      stream,
      eventLogger,
    });
    scoped.bindModel(() => runner.turns.activeModel() ?? agent.state.model);
    abortRunner = () => runner.abort();
    if (eventLog.events.length > 0) {
      runner.turns.syncBufferFromLog();
    }
    return runner;
  }

  getAgentId(): string {
    return this.deps.agentId;
  }

  get currentEvents(): readonly SessionEvent[] {
    return this.eventLog.events;
  }

  get hasWriteError(): boolean {
    return this.eventLog.hasWriteError;
  }

  subscribeEvents(listener: (event: SessionEvent) => void): () => void {
    return this.eventLog.subscribe(listener);
  }

  markReloadPending(): void {
    this.pendingReload = true;
  }

  sendMessage(
    message: string,
    attachments: ReadonlyArray<Attachment>,
    onEvent: RunnerEventHandler,
    meta?: SendMessageMeta,
  ): Promise<void> {
    return this.turns.sendMessage(message, attachments, onEvent, meta);
  }

  retryLastTurn(onEvent: RunnerEventHandler): Promise<void> {
    return this.turns.retryLastTurn(onEvent);
  }

  withdrawLastTurn(): Promise<number> {
    return this.turns.withdrawLastTurn();
  }

  abort(): void {
    this.turns.abort();
  }

  dispose(): Promise<void> {
    this.disposeTask ??= this.runDispose();
    return this.disposeTask;
  }

  private async runDispose(): Promise<void> {
    this.turns.beginClosing();
    this.turns.abort();
    await settleWithin(this.turns.settled, SESSION_DRAIN_TIMEOUT_MS, (outcome) => {
      if (outcome === "timeout") {
        this.log.error(
          "session %s did not settle within %dms after abort; releasing anyway",
          this.deps.sessionId,
          SESSION_DRAIN_TIMEOUT_MS,
        );
      }
    });
    await this.eventLog.flush().catch((err: unknown) => {
      this.log.error(err, "session %s event log flush failed during dispose", this.deps.sessionId);
    });
    this.deps.observer.closed(this.live.scope);
    this.controlBus.setEventSink(null);
    releaseSessionResources(this.deps.sessionId, this.log);
  }

  resolveControlRequest(requestId: string, decision: unknown): Promise<void> {
    return this.controlBus.resolve(requestId, decision);
  }

  getTurnContext(): TurnContextSnapshot {
    return this.turns.getTurnContext();
  }

  isBusy(): boolean {
    return this.turns.isBusy();
  }

  getStatus(): SessionStatus {
    return this.turns.getStatus();
  }

  applyDefaultModel(globalDefaultModel: string | undefined): void {
    if (this.isBusy()) return;
    this.config.applyDefaultModel(globalDefaultModel);
  }

  applySampling(sampling: SamplingParams | undefined): void {
    if (!this.config.profile()) return;
    this.config.recomposeStream(sampling, this.contributions);
  }

  applyThinkingLevel(thinkingLevel: ThinkingLevel | undefined): void {
    this.config.applyThinkingLevel(thinkingLevel);
  }

  async applyReload(): Promise<void> {
    const store = this.deps.agents.get(this.deps.agentId);
    if (!store) return;
    try {
      const profile = store.getProfile();
      const scoped = createSessionScope({
        agentId: this.deps.agentId,
        sessionId: this.deps.sessionId,
        profile,
        controlBus: this.controlBus,
      });
      scoped.bindModel(() => this.turns.activeModel() ?? this.agent.state.model);
      const assembled = await assembleSession(assemblyInput(this.deps, scoped, profile, this.log));
      this.contributions = assembled.contributions;
      this.live.scope = scoped.scope;
      this.systemPrompt = assembled.systemPrompt;
      this.regions.clear();
      this.applySystemMessage();
      this.namespaces.reset(assembled.tools);
      this.config.applyDefaultModel(this.deps.runConfig.current().defaultModel);
      this.applyThinkingLevel(this.deps.runConfig.current().thinkingLevel);
      this.config.recomposeStream(this.deps.runConfig.current().sampling, this.contributions);
      this.events.reload(this.live.scope);
      this.log.info("agent config reloaded for live session: %s", this.deps.sessionId);
    } catch (err) {
      this.log.warn(err, "agent config reload failed, keeping previous config");
    }
  }

  private async resolvePendingReload(): Promise<void> {
    if (!this.pendingReload) return;
    this.pendingReload = false;
    await this.applyReload();
  }

  private async prepareTurn(): Promise<void> {
    this.config.ensureModel();
    const turn: TurnStart = {
      tools: this.namespaces,
      setContextRegion: (kind, text) => {
        this.regions.set(kind, text);
        this.applySystemMessage();
      },
    };
    await this.events.turnStart(this.live.scope, turn);
  }

  private async compactContext(input: CompactContextInput): Promise<void> {
    const request: CompactionRequest = {
      mode: input.mode,
      log: this.eventLog,
      entries: input.entries,
      context: {
        currentTokens: input.currentTokens,
        contextWindow: this.turns.contextWindow(),
        systemPromptTokens: estimateTokens(this.agent.state.systemPrompt),
        toolSchemaTokens: estimateToolsTokens(this.agent.state.tools),
        maxOutputTokens: this.turns.maxOutputTokens(),
      },
      summarize: this.summarizer,
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
      ...(input.targetTailRatio !== undefined ? { targetTailRatio: input.targetTailRatio } : {}),
      ...(input.ignoreSeqs !== undefined ? { ignoreSeqs: input.ignoreSeqs } : {}),
    };
    await this.events.compactContext(this.live.scope, request);
  }

  private async finishTurn(precomputedEntries?: readonly DerivedMessageEntry[]): Promise<void> {
    const entries = precomputedEntries ?? deriveMessageEntries(this.eventLog.events);
    const turn: TurnEnd = {
      log: this.eventLog,
      entries,
      context: {
        currentTokens: readCurrentTokensFromEntries(
          entries,
          this.agent.state.messages,
          this.agent.state.systemPrompt,
          this.agent.state.tools,
        ),
        contextWindow: this.turns.contextWindow(),
        systemPromptTokens: estimateTokens(this.agent.state.systemPrompt),
        toolSchemaTokens: estimateToolsTokens(this.agent.state.tools),
        maxOutputTokens: this.turns.maxOutputTokens(),
      },
      summarize: this.summarizer,
    };
    await this.events.turnEnd(this.live.scope, turn);
  }

  private applySystemMessage(): void {
    const rendered = this.regions.render(this.systemPrompt);
    updateLeadingSystemContent(this.agent, () => rendered);
  }
}

function assemblyInput(
  deps: SessionRunnerDeps,
  scoped: ScopedSession,
  profile: AgentProfile,
  log: Context["logger"],
): AssemblyInput {
  return {
    ctx: deps.ctx,
    sessions: deps.sessions,
    scoped,
    profile,
    sessionId: deps.sessionId,
    project: deps.project,
    access: deps.access,
    log,
  };
}
