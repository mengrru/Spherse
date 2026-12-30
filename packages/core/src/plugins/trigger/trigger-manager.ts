import type { Logger } from "../../logger.js";
import { createSilentLogger } from "../../logger.js";
import type { AgentsService } from "../../services/agents/agents-service.js";
import type { TriggerEntry, TriggerLogEntry } from "../../types.js";
import { Emitter } from "./emitter.js";
import { TriggerExecutor, type TriggerEventPayload, type TriggerSessions } from "./executor.js";
import { getNextCronDate, TriggerScheduler, type TriggerRef } from "./scheduler.js";
import { isReservedEventName } from "./validation.js";

export type { TriggerEventPayload } from "./executor.js";

export type TriggerEventName =
  | "trigger_triggered"
  | "trigger_completed"
  | "trigger_failed"
  | "trigger_updated";

export interface TriggerManagerDeps {
  sessions: TriggerSessions;
  agents: Pick<AgentsService, "list" | "get">;
  logger?: Logger;
  getLocale?: () => string | undefined;
}

export class TriggerManager extends Emitter<TriggerEventName, TriggerEventPayload> {
  private readonly agents: TriggerManagerDeps["agents"];
  private readonly logger: Logger;
  private readonly scheduler: TriggerScheduler;
  private readonly executor: TriggerExecutor;

  constructor(deps: TriggerManagerDeps) {
    super();
    this.agents = deps.agents;
    this.logger = deps.logger ?? createSilentLogger();
    this.executor = new TriggerExecutor({
      sessions: deps.sessions,
      getTriggerStore: (agentId) => this.getTriggerStore(agentId),
      logger: this.logger,
      getLocale: deps.getLocale,
    });
    this.executor.on("trigger_triggered", (payload) => this.publish("trigger_triggered", payload));
    this.executor.on("trigger_completed", (payload) => this.publish("trigger_completed", payload));
    this.executor.on("trigger_failed", (payload) => this.publish("trigger_failed", payload));
    this.scheduler = new TriggerScheduler({
      readAll: () => this.readAllTriggers(),
      onDue: (ref) => {
        void this.executor.fire(ref.entry, ref.agentId, ref.agentName, "");
      },
      isRunning: (triggerId) => this.executor.isRunning(triggerId),
    });
  }

  private getTriggerStore(agentId: string) {
    return this.agents.get(agentId)?.triggers ?? null;
  }

  private async readAllTriggers(): Promise<TriggerRef[]> {
    const result: TriggerRef[] = [];
    for (const profile of this.agents.list()) {
      const store = this.agents.get(profile.id);
      if (!store) continue;
      const entries = await store.triggers.list();
      for (const entry of entries) {
        result.push({ agentId: profile.id, agentName: profile.name, entry });
      }
    }
    return result;
  }

  async onTimeTick(): Promise<void> {
    await this.scheduler.onTimeTick();
  }

  async onUserEvent(eventName: string, payload: string): Promise<number> {
    if (isReservedEventName(eventName)) return 0;

    let fired = 0;
    for (const { agentId, agentName, entry } of await this.readAllTriggers()) {
      if (entry.type !== "event" || !entry.enabled || !entry.eventName) continue;
      if (entry.eventName !== eventName) continue;
      if (this.executor.isRunning(entry.id)) continue;

      fired++;
      void this.executor.fire(entry, agentId, agentName, payload, eventName);
    }
    return fired;
  }

  async list(agentId: string): Promise<TriggerEntry[]> {
    return (await this.getTriggerStore(agentId)?.list()) ?? [];
  }

  async listProject(): Promise<{ agentId: string; entry: TriggerEntry; nextTriggerAt: Date | null }[]> {
    const result: { agentId: string; entry: TriggerEntry; nextTriggerAt: Date | null }[] = [];
    for (const { agentId, entry } of await this.readAllTriggers()) {
      const next =
        entry.enabled && entry.type === "time" && entry.cron
          ? getNextCronDate(entry.cron)
          : null;
      result.push({ agentId, entry, nextTriggerAt: next });
    }
    return result;
  }

  async get(agentId: string, triggerId: string): Promise<TriggerEntry | null> {
    return (await this.getTriggerStore(agentId)?.get(triggerId)) ?? null;
  }

  async create(agentId: string, entry: TriggerEntry): Promise<void> {
    await this.getTriggerStore(agentId)?.create(entry);
    this.publish("trigger_updated", { agentId, triggerId: entry.id, trigger: entry });
  }

  async update(agentId: string, triggerId: string, partial: Partial<TriggerEntry>): Promise<TriggerEntry | null> {
    const updated = (await this.getTriggerStore(agentId)?.update(triggerId, partial)) ?? null;
    if (updated) {
      if (updated.type === "time" && updated.cron) {
        this.scheduler.markFired(triggerId, updated.cron);
      } else {
        this.scheduler.invalidate(triggerId);
      }
      this.publish("trigger_updated", { agentId, triggerId, trigger: updated });
    }
    return updated;
  }

  async delete(agentId: string, triggerId: string): Promise<void> {
    await this.getTriggerStore(agentId)?.delete(triggerId);
    this.scheduler.invalidate(triggerId);
    this.publish("trigger_updated", { agentId, triggerId });
  }

  async deleteAllForAgent(agentId: string): Promise<void> {
    const store = this.getTriggerStore(agentId);
    for (const entry of (await store?.list()) ?? []) {
      this.scheduler.invalidate(entry.id);
    }
    await store?.deleteAll();
    this.logger.info({ agentId }, "agent triggers deleted");
  }

  async getNextTrigger(agentId: string, triggerId: string): Promise<Date | null> {
    const entry = await this.get(agentId, triggerId);
    if (!entry || !entry.enabled || entry.type !== "time" || !entry.cron) return null;
    return getNextCronDate(entry.cron);
  }

  async getRecentLogs(agentId: string, limit?: number): Promise<TriggerLogEntry[]> {
    return (await this.getTriggerStore(agentId)?.getRecentLogs(limit)) ?? [];
  }

  stopAll(): void {
    this.executor.forgetAll();
    this.logger.info("trigger manager stopped");
  }

  async runNow(agentId: string, triggerId: string): Promise<TriggerEntry | null> {
    const entry = await this.get(agentId, triggerId);
    if (!entry) return null;
    if (this.executor.isRunning(triggerId)) return entry;
    if (entry.type === "time" && entry.cron) {
      this.scheduler.markFired(triggerId, entry.cron);
    }
    const agentName = this.agents.get(agentId)?.getProfile().name ?? "";
    void this.executor.fire(entry, agentId, agentName, "");
    return entry;
  }
}
