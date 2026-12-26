import { Service, type Context } from "../../cordis.js";
import { localeOf } from "../../locale.js";
import { loggerOf, type Logger } from "../../logger.js";
import type { TriggerEntry, TriggerLogEntry } from "../../types.js";
import type { Listener } from "./emitter.js";
import { TimerService } from "./timer-service.js";
import { TriggerManager, type TriggerEventName, type TriggerEventPayload } from "./trigger-manager.js";

export class TriggerService extends Service {
  static inject = ["agents", "project", "sessions"];

  private readonly home: Context;
  private readonly logger: Logger;
  private readonly manager: TriggerManager;
  private timer: TimerService | null = null;

  constructor(ctx: Context) {
    super(ctx, "triggers");
    this.home = ctx;
    this.logger = loggerOf(ctx);
    this.manager = new TriggerManager({
      sessions: ctx.sessions,
      agents: ctx.agents,
      logger: this.logger,
      getLocale: () => localeOf(ctx),
    });
  }

  async [Service.init](): Promise<void> {
    const logger = this.logger;
    this.timer = new TimerService(() => {
      void this.manager.onTimeTick().catch((err: unknown) => {
        logger.warn({ err }, "trigger scheduler tick failed");
      });
    }, logger);
    this.timer.start();
    this.home.effect(() => () => this.shutdown());
  }

  private shutdown(): void {
    this.timer?.stop();
    this.timer = null;
    this.manager.stopAll();
  }

  on(event: TriggerEventName, listener: Listener<TriggerEventPayload>): () => void {
    const dispose = this.ctx.effect(() => this.manager.on(event, listener));
    return () => {
      void dispose();
    };
  }

  off(event: TriggerEventName, listener: Listener<TriggerEventPayload>): void {
    this.manager.off(event, listener);
  }

  onTimeTick(): Promise<void> {
    return this.manager.onTimeTick();
  }

  onUserEvent(eventName: string, payload: string): Promise<number> {
    return this.manager.onUserEvent(eventName, payload);
  }

  list(agentId: string): Promise<TriggerEntry[]> {
    return this.manager.list(agentId);
  }

  listProject(): Promise<{ agentId: string; entry: TriggerEntry; nextTriggerAt: Date | null }[]> {
    return this.manager.listProject();
  }

  get(agentId: string, triggerId: string): Promise<TriggerEntry | null> {
    return this.manager.get(agentId, triggerId);
  }

  create(agentId: string, entry: TriggerEntry): Promise<void> {
    return this.manager.create(agentId, entry);
  }

  update(agentId: string, triggerId: string, partial: Partial<TriggerEntry>): Promise<TriggerEntry | null> {
    return this.manager.update(agentId, triggerId, partial);
  }

  delete(agentId: string, triggerId: string): Promise<void> {
    return this.manager.delete(agentId, triggerId);
  }

  deleteAllForAgent(agentId: string): Promise<void> {
    return this.manager.deleteAllForAgent(agentId);
  }

  getNextTrigger(agentId: string, triggerId: string): Promise<Date | null> {
    return this.manager.getNextTrigger(agentId, triggerId);
  }

  getRecentLogs(agentId: string, limit?: number): Promise<TriggerLogEntry[]> {
    return this.manager.getRecentLogs(agentId, limit);
  }

  runNow(agentId: string, triggerId: string): Promise<TriggerEntry | null> {
    return this.manager.runNow(agentId, triggerId);
  }
}

declare module "cordis" {
  interface Context {
    triggers: TriggerService;
  }
}
