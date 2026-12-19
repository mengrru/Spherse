import { FIBER_STATE_CODE, Service, type Context, type Fiber } from "../../cordis.js";
import type { SessionInfo } from "../../types.js";
import { NotFoundError, StoreClosedError, ValidationError } from "../../errors.js";
import type { AgentStore } from "../../store/agent-store.js";
import type { AgentsService } from "../agents/agents-service.js";
import type { ModelsService } from "../models/models-service.js";
import type { Attachment } from "../session/attachments/index.js";
import type { SessionScope } from "../session/events.js";
import { SessionComponent } from "../session/session-component.js";
import type { RunnerEventHandler, SessionRunner } from "../session/session-runner.js";
import { computeSessionStatusFromEntries, type SessionStatus } from "../session/status.js";
import { cleanupSessionToolOutputs } from "../../store/tool-output-store.js";
import type { SessionObserver } from "./cordis-events.js";
import type { SessionEvent, SendMessageMeta } from "./events.js";
import { deriveHistoryEntries, deriveMessageEntries, type DerivedMessageEntry } from "./fold.js";
import { RunConfigHolder, type RunConfig, type RunConfigSource } from "./run-config.js";
import type { ProjectMessageSearchHit } from "./search.js";
import type { TurnContextSnapshot } from "./types.js";

export interface SessionsServiceConfig {
  runConfig?: RunConfig;
}

interface SessionEntry {
  readonly agentId: string;
  readonly fiber: Fiber;
  readonly runner: SessionRunner;
}

interface PendingRestore {
  readonly agentId: string;
  invalidated: boolean;
  promise: Promise<string>;
}

interface HistoryCacheEntry {
  version: number;
  entries: DerivedMessageEntry[];
}

const HISTORY_CACHE_LIMIT = 32;
const SEARCH_PREFETCH_LIMIT = 400;

function isStoreClosedError(err: unknown): boolean {
  return err instanceof StoreClosedError;
}

export class SessionsService extends Service {
  static inject = ["agents", "models"];

  private readonly home: Context;
  private readonly agents: AgentsService;
  private readonly models: ModelsService;
  private readonly runConfigHolder: RunConfigHolder;
  private readonly runConfigView: RunConfigSource;
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly pendingRestores = new Map<string, PendingRestore>();
  private readonly historyCache = new Map<string, HistoryCacheEntry>();
  private readonly observeEvent = (scope: SessionScope, event: SessionEvent): void => {
    void this.home
      .parallel(this, "session/event", scope, event)
      .catch((err: unknown) => {
        this.home.logger.error(err);
      });
  };
  private readonly observeClosed = (scope: SessionScope): void => {
    void this.home
      .parallel(this, "session/closed", scope)
      .catch((err: unknown) => {
        this.home.logger.error(err);
      });
  };

  constructor(ctx: Context, config: SessionsServiceConfig = {}) {
    super(ctx, "sessions");
    this.home = ctx;
    this.agents = ctx.agents;
    this.models = ctx.models;
    this.runConfigHolder = new RunConfigHolder(config.runConfig);
    this.runConfigView = Object.freeze({ current: () => this.runConfigHolder.current() });
    ctx.effect(() => () => this.closeAll());
    ctx.on("agent/updated", (profile) => this.markReloadPending(profile.id));
    this.agents.beforeDelete((agentId) => this.evictAgent(agentId));
  }

  get runConfig(): RunConfigSource {
    return this.runConfigView;
  }

  private observerOf(): SessionObserver {
    return {
      event: (scope, event) => this.observeEvent(scope, event),
      closed: (scope) => this.observeClosed(scope),
    };
  }

  async createSession(agentId: string, source?: string, title?: string): Promise<string> {
    const store = this.agents.get(agentId);
    if (!store) throw new NotFoundError(`Agent profile "${agentId}" not found`);
    const sessionId = await store.sessions.createSession(title, source);
    const entry = await this.openEntry(agentId, sessionId);
    this.sessions.set(sessionId, entry);
    this.home.logger.info("session created: %s (agent %s)", sessionId, agentId);
    return sessionId;
  }

  async restoreSession(agentId: string, sessionId: string): Promise<string> {
    const active = this.sessions.get(sessionId);
    if (active) {
      if (active.agentId !== agentId) {
        throw new NotFoundError(`Session "${sessionId}" is not available`);
      }
      return sessionId;
    }
    const pending = this.pendingRestores.get(sessionId);
    if (pending) {
      if (pending.agentId !== agentId) {
        throw new NotFoundError(`Session "${sessionId}" is not available`);
      }
      return pending.promise;
    }
    const record: PendingRestore = { agentId, invalidated: false, promise: Promise.resolve(sessionId) };
    record.promise = this.restoreEntry(agentId, sessionId, record).finally(() => {
      if (this.pendingRestores.get(sessionId) === record) {
        this.pendingRestores.delete(sessionId);
      }
    });
    this.pendingRestores.set(sessionId, record);
    return record.promise;
  }

  private async restoreEntry(agentId: string, sessionId: string, record: PendingRestore): Promise<string> {
    await this.assertRestorable(agentId, sessionId);
    let entry: SessionEntry;
    try {
      entry = await this.openEntry(agentId, sessionId);
    } catch (err) {
      if (isStoreClosedError(err)) {
        throw new NotFoundError(`Session "${sessionId}" is not available`);
      }
      throw err;
    }
    if (record.invalidated) {
      await this.closeEntry(entry);
      throw new NotFoundError(`Session "${sessionId}" is not available`);
    }
    try {
      await this.assertRestorable(agentId, sessionId);
    } catch (err) {
      await this.closeEntry(entry);
      throw err;
    }
    this.sessions.set(sessionId, entry);
    this.home.logger.info("session restored: %s", sessionId);
    return sessionId;
  }

  private async openEntry(agentId: string, sessionId: string): Promise<SessionEntry> {
    let fiber: Fiber;
    try {
      fiber = this.home
        .isolate("session")
        .use(SessionComponent, { agentId, sessionId, observer: this.observerOf() });
    } catch (err) {
      if (this.home.fiber.uid === null) {
        throw new NotFoundError(`Session "${sessionId}" is not available`);
      }
      throw err;
    }
    try {
      await fiber;
    } catch (err) {
      await fiber.dispose();
      throw err;
    }
    if (fiber.state !== FIBER_STATE_CODE.ACTIVE) {
      throw new NotFoundError(`Session "${sessionId}" is not available`);
    }
    return { agentId, fiber, runner: fiber.ctx.session };
  }

  private async closeEntry(entry: SessionEntry): Promise<void> {
    try {
      await entry.fiber.dispose();
    } catch (err) {
      this.home.logger.error(err);
    }
  }

  private activeEntry(sessionId: string): SessionEntry {
    const entry = this.sessions.get(sessionId);
    if (!entry) throw new NotFoundError(`No active session "${sessionId}"`);
    return entry;
  }

  private requireAgentStore(agentId: string): AgentStore {
    const store = this.agents.get(agentId);
    if (!store) throw new NotFoundError(`Agent "${agentId}" not found`);
    return store;
  }

  private async assertRestorable(agentId: string, sessionId: string): Promise<void> {
    try {
      const store = this.agents.get(agentId);
      if (!store) throw new NotFoundError(`Agent "${agentId}" not found`);
      const session = await store.sessions.getSession(sessionId);
      if (!session || session.status !== "active") {
        throw new NotFoundError(`Session "${sessionId}" is not active`);
      }
    } catch (err) {
      if (err instanceof NotFoundError) throw err;
      if (isStoreClosedError(err)) {
        throw new NotFoundError(`Session "${sessionId}" is not available`);
      }
      throw err;
    }
  }

  private markReloadPending(agentId: string): void {
    for (const entry of this.sessions.values()) {
      if (entry.agentId === agentId) entry.runner.markReloadPending();
    }
  }

  private async evictIfDiverged(sessionId: string, entry: SessionEntry): Promise<void> {
    if (!entry.runner.hasWriteError) return;
    if (this.sessions.get(sessionId) === entry) {
      this.sessions.delete(sessionId);
    }
    await this.closeEntry(entry);
  }

  async sendMessage(
    sessionId: string,
    message: string,
    attachments: ReadonlyArray<Attachment>,
    onEvent: RunnerEventHandler,
    meta?: SendMessageMeta,
  ): Promise<void> {
    const entry = this.activeEntry(sessionId);
    try {
      await entry.runner.sendMessage(message, attachments, onEvent, meta);
    } finally {
      await this.evictIfDiverged(sessionId, entry);
    }
  }

  abortSession(sessionId: string): void {
    this.sessions.get(sessionId)?.runner.abort();
  }

  async retryLastTurn(sessionId: string, onEvent: RunnerEventHandler): Promise<void> {
    const entry = this.activeEntry(sessionId);
    try {
      await entry.runner.retryLastTurn(onEvent);
    } finally {
      await this.evictIfDiverged(sessionId, entry);
    }
  }

  async withdrawLastTurn(sessionId: string): Promise<number> {
    const entry = this.activeEntry(sessionId);
    try {
      return await entry.runner.withdrawLastTurn();
    } finally {
      await this.evictIfDiverged(sessionId, entry);
    }
  }

  async resolveControlRequest(sessionId: string, requestId: string, decision: unknown): Promise<void> {
    await this.sessions.get(sessionId)?.runner.resolveControlRequest(requestId, decision);
  }

  getTurnContext(sessionId: string): TurnContextSnapshot {
    return this.activeEntry(sessionId).runner.getTurnContext();
  }

  subscribeSessionEvents(
    sessionId: string,
    listener: (event: SessionEvent) => void,
  ): (() => void) | null {
    return this.sessions.get(sessionId)?.runner.subscribeEvents(listener) ?? null;
  }

  getActiveSessionEvents(sessionId: string): readonly SessionEvent[] | null {
    return this.sessions.get(sessionId)?.runner.currentEvents ?? null;
  }

  async readSessionEventsAfter(
    agentId: string,
    sessionId: string,
    sinceSeq: number,
    limit: number,
  ): Promise<SessionEvent[]> {
    const entry = this.sessions.get(sessionId);
    if (entry) {
      const start = Math.max(0, sinceSeq + 1);
      return entry.runner.currentEvents.slice(start, start + limit);
    }
    return this.requireAgentStore(agentId).sessions.readEventsAfter(sessionId, sinceSeq, limit);
  }

  async getSessionLastSeq(agentId: string, sessionId: string): Promise<number> {
    const entry = this.sessions.get(sessionId);
    if (entry) {
      const events = entry.runner.currentEvents;
      return events.length > 0 ? events[events.length - 1].seq : -1;
    }
    return (await this.requireAgentStore(agentId).sessions.maxSeq(sessionId)) ?? -1;
  }

  async getSessionStatus(agentId: string, sessionId: string): Promise<SessionStatus> {
    const entry = this.sessions.get(sessionId);
    if (entry) return entry.runner.getStatus();
    const store = this.requireAgentStore(agentId);
    if (!(await store.sessions.getSession(sessionId))) {
      throw new NotFoundError(`Session "${sessionId}" not found`);
    }
    const entries = deriveMessageEntries(await store.sessions.readEvents(sessionId));
    return computeSessionStatusFromEntries(
      entries,
      store.getProfile(),
      (modelId) => this.models.resolveModelById(modelId),
      this.runConfigHolder.current().defaultModel,
    );
  }

  destroySession(sessionId: string): Promise<void> {
    const entry = this.sessions.get(sessionId);
    if (entry) this.sessions.delete(sessionId);
    const pending = this.pendingRestores.get(sessionId);
    if (pending) pending.invalidated = true;
    return entry ? this.closeEntry(entry) : Promise.resolve();
  }

  async delete(agentId: string, sessionId: string): Promise<void> {
    const store = this.agents.get(agentId);
    if (!store) return;
    const owner = this.sessions.get(sessionId)?.agentId ?? this.pendingRestores.get(sessionId)?.agentId;
    if (owner !== undefined && owner !== agentId) {
      throw new NotFoundError(`Session "${sessionId}" is not available`);
    }
    this.destroySession(sessionId).catch((err: unknown) => {
      this.home.logger.error(err);
    });
    void cleanupSessionToolOutputs(store.fs, ".", sessionId, this.home.logger);
    await store.sessions.archiveSession(sessionId);
  }

  releaseSession(sessionId: string): boolean {
    const entry = this.sessions.get(sessionId);
    if (!entry || entry.runner.isBusy()) return false;
    this.sessions.delete(sessionId);
    void this.closeEntry(entry);
    return true;
  }

  hasActiveSession(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  async evictAgent(agentId: string): Promise<void> {
    const evicted: SessionEntry[] = [];
    for (const [sessionId, entry] of this.sessions) {
      if (entry.agentId !== agentId) continue;
      this.sessions.delete(sessionId);
      evicted.push(entry);
    }
    for (const pending of this.pendingRestores.values()) {
      if (pending.agentId === agentId) pending.invalidated = true;
    }
    await Promise.all(evicted.map((entry) => this.closeEntry(entry)));
  }

  private closeAll(): void {
    this.sessions.clear();
    for (const pending of this.pendingRestores.values()) {
      pending.invalidated = true;
    }
  }

  setDefaultModel(model: string | undefined): void {
    this.runConfigHolder.update({ defaultModel: model });
    for (const entry of this.sessions.values()) {
      entry.runner.applyDefaultModel(model);
    }
  }

  setSampling(sampling: RunConfig["sampling"]): void {
    this.runConfigHolder.update({ sampling });
    for (const entry of this.sessions.values()) {
      entry.runner.applySampling(sampling);
    }
  }

  setThinkingLevel(thinkingLevel: RunConfig["thinkingLevel"]): void {
    this.runConfigHolder.update({ thinkingLevel });
    for (const entry of this.sessions.values()) {
      entry.runner.applyThinkingLevel(thinkingLevel);
    }
  }

  async getSession(agentId: string, sessionId: string): Promise<SessionInfo | null> {
    const store = this.agents.get(agentId);
    if (!store) return null;
    return store.sessions.getSession(sessionId);
  }

  async listSessions(agentId: string): Promise<SessionInfo[]> {
    const store = this.agents.get(agentId);
    if (!store) return [];
    return store.sessions.listSessions();
  }

  async listSessionsPage(
    agentId: string,
    limit: number,
    offset: number,
  ): Promise<{ items: SessionInfo[]; hasMore: boolean }> {
    const store = this.agents.get(agentId);
    if (!store) return { items: [], hasMore: false };
    return store.sessions.listSessionsPage(limit, offset);
  }

  async listProjectSessions(perPage: number): Promise<{
    sessions: SessionInfo[];
    byAgent: Record<string, { hasMore: boolean; loaded: number }>;
  }> {
    const effectivePerPage = Math.max(1, perPage);
    const sessions: SessionInfo[] = [];
    const byAgent: Record<string, { hasMore: boolean; loaded: number }> = {};
    for (const profile of this.agents.list()) {
      const store = this.agents.get(profile.id);
      if (!store) continue;
      const page = await store.sessions.listSessionsPage(effectivePerPage, 0);
      if (page.items.length === 0 && !page.hasMore) continue;
      sessions.push(...page.items);
      byAgent[profile.id] = { hasMore: page.hasMore, loaded: page.items.length };
    }
    sessions.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    return { sessions, byAgent };
  }

  async renameSession(agentId: string, sessionId: string, title: string): Promise<SessionInfo> {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) throw new ValidationError("title is required");
    if (trimmedTitle.length > 80) {
      throw new ValidationError("title must be 80 characters or less");
    }

    const store = this.requireAgentStore(agentId);

    const session = await store.sessions.getSession(sessionId);
    if (!session) throw new NotFoundError(`Session "${sessionId}" not found`);

    await store.sessions.updateSessionTitle(sessionId, trimmedTitle);
    return {
      ...session,
      title: trimmedTitle,
    };
  }

  async getSessionHistory(agentId: string, sessionId: string): Promise<unknown[]> {
    const store = this.agents.get(agentId);
    if (!store) return [];
    return deriveHistoryEntries(await store.sessions.readEvents(sessionId)).map((entry) => entry.message);
  }

  async getRecentSessionHistory(
    agentId: string,
    sessionId: string,
    limit: number,
    beforeId?: number,
  ): Promise<{
    entries: Array<{ id: number; message: unknown; source?: "triggered"; triggerName?: string }>;
    hasMore: boolean;
    oldestId: number | null;
  }> {
    const store = this.agents.get(agentId);
    if (!store) return { entries: [], hasMore: false, oldestId: null };
    const projected = await this.derivedHistoryEntries(agentId, sessionId);
    const before = beforeId ?? Number.POSITIVE_INFINITY;
    const eligible = projected.filter((entry) => entry.seq < before);
    let start = Math.max(0, eligible.length - limit);
    while (start > 0 && eligible[start].message.role === "toolResult") {
      start--;
    }
    const selected = eligible.slice(start);
    return {
      entries: selected.map((entry) => ({
        id: entry.seq,
        message: entry.message,
        ...(entry.source !== undefined ? { source: entry.source } : {}),
        ...(entry.triggerName !== undefined ? { triggerName: entry.triggerName } : {}),
      })),
      hasMore: selected.length < eligible.length,
      oldestId: selected[0]?.seq ?? null,
    };
  }

  async searchProjectMessages(query: string, limit: number): Promise<ProjectMessageSearchHit[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const hits: ProjectMessageSearchHit[] = [];
    for (const profile of this.agents.list()) {
      const store = this.agents.get(profile.id);
      if (!store) continue;
      for (const hit of await store.sessions.searchMessages(trimmed, SEARCH_PREFETCH_LIMIT)) {
        hits.push({ ...hit, agentId: profile.id });
      }
    }
    hits.sort((a, b) => b.time - a.time || b.seq - a.seq);
    return hits.slice(0, limit);
  }

  private async derivedHistoryEntries(agentId: string, sessionId: string): Promise<DerivedMessageEntry[]> {
    const store = this.agents.get(agentId);
    if (!store) return [];
    const key = `${agentId}:${sessionId}`;
    const currentCount = await store.sessions.readEventCount(sessionId);
    const cached = this.historyCache.get(key);
    if (cached && cached.version === currentCount) {
      this.historyCache.delete(key);
      this.historyCache.set(key, cached);
      return cached.entries;
    }
    const events = await store.sessions.readEvents(sessionId);
    const entries = deriveHistoryEntries(events);
    this.historyCache.delete(key);
    while (this.historyCache.size >= HISTORY_CACHE_LIMIT) {
      const oldest = this.historyCache.keys().next().value;
      if (oldest === undefined) break;
      this.historyCache.delete(oldest);
    }
    this.historyCache.set(key, { version: events.length, entries });
    return entries;
  }
}

declare module "cordis" {
  interface Context {
    sessions: SessionsService;
  }
}
