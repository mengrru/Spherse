import type { Logger } from "../../logger.js";
import { createSilentLogger } from "../../logger.js";
import type { SessionsService } from "../../services/sessions/sessions-service.js";
import type { TriggerStore } from "../../store/trigger.js";
import type { TriggerEntry, TriggerLogEntry } from "../../types.js";
import { Emitter } from "./emitter.js";
import { resolveTemplateVars } from "./template.js";

export interface TriggerEventPayload {
  agentId: string;
  triggerId: string;
  eventName?: string;
  sessionId?: string;
  triggeredAt?: number;
  status?: string;
  error?: string;
  trigger?: TriggerEntry;
}

export type TriggerSessions = Pick<
  SessionsService,
  "createSession" | "restoreSession" | "sendMessage" | "getSession"
>;

export async function sessionExists(
  sessions: TriggerSessions,
  agentId: string,
  sessionId: string,
): Promise<boolean> {
  return (await sessions.getSession(agentId, sessionId))?.status === "active";
}

interface TurnMessage {
  role?: string;
  stopReason?: string;
  errorMessage?: string;
}

function readTurnError(event: { messages?: unknown }): string | undefined {
  if (!Array.isArray(event.messages)) return undefined;
  const lastAssistant = [...event.messages]
    .reverse()
    .find((message) => (message as TurnMessage)?.role === "assistant") as TurnMessage | undefined;
  if (lastAssistant?.stopReason === "error") {
    return lastAssistant.errorMessage
      ? `turn ended with error: ${lastAssistant.errorMessage}`
      : 'turn ended with stopReason "error"';
  }
  if (lastAssistant?.stopReason === "aborted") {
    return "turn aborted";
  }
  return undefined;
}

export type TriggerExecutorEventName = "trigger_triggered" | "trigger_completed" | "trigger_failed";

export interface TriggerExecutorDeps {
  sessions: TriggerSessions;
  getTriggerStore(agentId: string): TriggerStore | null;
  logger?: Logger;
  getLocale?: () => string | undefined;
}

export class TriggerExecutor extends Emitter<TriggerExecutorEventName, TriggerEventPayload> {
  private readonly inProgress = new Set<string>();
  private readonly logger: Logger;

  constructor(private readonly deps: TriggerExecutorDeps) {
    super();
    this.logger = deps.logger ?? createSilentLogger();
  }

  isRunning(triggerId: string): boolean {
    return this.inProgress.has(triggerId);
  }

  forgetAll(): void {
    this.inProgress.clear();
  }

  async fire(
    entry: TriggerEntry,
    agentId: string,
    agentName: string,
    payload: string,
    eventName?: string,
  ): Promise<void> {
    if (this.inProgress.has(entry.id)) return;
    this.inProgress.add(entry.id);

    const now = Date.now();
    const triggerName = entry.name || (entry.type === "time" ? entry.cron! : entry.eventName!);

    const logEntry: TriggerLogEntry = {
      triggerId: entry.id,
      triggerName,
      agentName,
      eventName,
      sessionId: "",
      triggeredAt: now,
      status: "running",
    };

    try {
      this.publish("trigger_triggered", { agentId, triggerId: entry.id, eventName, triggeredAt: now });

      const { sessions } = this.deps;
      let sessionId: string;

      switch (entry.mode) {
        case "new_session": {
          sessionId = await sessions.createSession(agentId, "triggered");
          break;
        }
        case "existing_session": {
          if (!entry.targetSessionId) {
            const err = "existing_session mode but no targetSessionId";
            this.logger.error({ triggerId: entry.id }, err);
            throw new Error(err);
          }
          if (!(await sessionExists(sessions, agentId, entry.targetSessionId))) {
            const err = `existing_session target "${entry.targetSessionId}" is not an active session`;
            this.logger.error({ triggerId: entry.id }, err);
            throw new Error(err);
          }
          sessionId = entry.targetSessionId;
          await sessions.restoreSession(agentId, sessionId);
          break;
        }
        case "reusable_session": {
          const bound = entry.boundSessionId;
          if (bound && (await sessionExists(sessions, agentId, bound))) {
            sessionId = bound;
            await sessions.restoreSession(agentId, sessionId);
          } else {
            sessionId = await sessions.createSession(agentId, "triggered");
            await this.deps.getTriggerStore(agentId)?.update(entry.id, { boundSessionId: sessionId });
          }
          break;
        }
        default: {
          const err = `unknown trigger mode: ${(entry as TriggerEntry).mode}`;
          this.logger.error({ triggerId: entry.id }, err);
          throw new Error(err);
        }
      }

      logEntry.sessionId = sessionId;
      await this.deps.getTriggerStore(agentId)?.appendLog(logEntry);

      const resolvedMessage = resolveTemplateVars(entry.message, {
        agentName,
        payload,
        locale: this.deps.getLocale?.(),
      });

      let agentEnded = false;
      let turnError: string | undefined;

      await sessions.sendMessage(
        sessionId,
        resolvedMessage,
        [],
        (event) => {
          if (event.type !== "agent_end") return;
          agentEnded = true;
          turnError = readTurnError(event);
        },
        { source: "triggered", triggerName },
      );

      if (turnError !== undefined) {
        throw new Error(turnError);
      }

      if (agentEnded) {
        await this.deps.getTriggerStore(agentId)?.appendLog({
          ...logEntry,
          completedAt: Date.now(),
          status: "success",
        });
        this.publish("trigger_completed", {
          agentId,
          triggerId: entry.id,
          sessionId,
          status: "success",
        });
      }
    } catch (err) {
      await this.deps.getTriggerStore(agentId)?.appendLog({
        ...logEntry,
        completedAt: Date.now(),
        status: "failed",
        error: String(err),
      });
      this.publish("trigger_failed", {
        agentId,
        triggerId: entry.id,
        error: String(err),
      });
    } finally {
      this.inProgress.delete(entry.id);
    }
  }
}
