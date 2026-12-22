import { nanoid } from "nanoid";
import { isValidCron, isReservedEventName, requiresTargetSession } from "@spherse/core/trigger/validation";
import { parseContract, RpcErrorCode, schemas } from "@spherse/contracts";
import { RpcAppError } from "../host/index.js";
import { defineProjectGroup } from "../registry/index.js";
import { invalidParams } from "./shared/errors.js";

export const triggersGroup = defineProjectGroup({
  name: "rpc-triggers",
  inject: ["triggers"],
  optional: true,
  methods: {
    "triggers.list": (ctx) => {
      const triggers = ctx.triggers;
      return async (params) => {
        const entries = await triggers.list(params.agentId);
        const result = [];
        for (const entry of entries) {
          result.push({
            ...entry,
            nextTriggerAt: (await triggers.getNextTrigger(params.agentId, entry.id))?.getTime() ?? null,
          });
        }
        return parseContract(schemas.triggerListResponse, result);
      };
    },
    "triggers.listProject": (ctx) => {
      const triggers = ctx.triggers;
      return async () => {
        const list = (await triggers.listProject()).map(({ agentId, entry, nextTriggerAt }) => ({
          agentId,
          ...entry,
          nextTriggerAt: nextTriggerAt?.getTime() ?? null,
        }));
        return parseContract(schemas.projectTriggerListResponse, { ok: true, triggers: list });
      };
    },
    "triggers.get": (ctx) => {
      const triggers = ctx.triggers;
      return async (params) => {
        const entry = await triggers.get(params.agentId, params.triggerId);
        if (!entry) throw new RpcAppError(RpcErrorCode.AppNotFound, "Trigger not found");
        return parseContract(schemas.triggerEntry, entry);
      };
    },
    "triggers.create": (ctx) => {
      const triggers = ctx.triggers;
      return async (params) => {
        if (params.type === "time") {
          if (!params.cron || !isValidCron(params.cron)) {
            throw invalidParams("invalid cron expression");
          }
        } else if (params.type === "event") {
          if (!params.eventName?.trim()) {
            throw invalidParams("eventName is required for event type");
          }
          if (isReservedEventName(params.eventName)) {
            throw invalidParams("eventName cannot use reserved prefix 'sp:'");
          }
        }
        if (requiresTargetSession(params.mode, params.targetSessionId)) {
          throw invalidParams("targetSessionId is required for existing_session mode");
        }
        const now = Date.now();
        const entry = {
          id: nanoid(),
          name: params.name,
          enabled: true,
          type: params.type,
          cron: params.type === "time" ? params.cron : undefined,
          eventName: params.type === "event" ? params.eventName : undefined,
          mode: params.mode,
          targetSessionId: params.targetSessionId,
          message: params.message,
          notify: params.notify,
          notificationMessage: params.notify ? params.notificationMessage : undefined,
          createdAt: now,
          updatedAt: now,
        };
        await triggers.create(params.agentId, entry);
        return parseContract(schemas.triggerEntry, entry);
      };
    },
    "triggers.update": (ctx) => {
      const triggers = ctx.triggers;
      return async (params) => {
        const { projectId: _projectId, agentId, triggerId, ...data } = params;
        if (data.cron !== undefined && !isValidCron(data.cron)) {
          throw invalidParams("invalid cron expression");
        }
        if (data.eventName !== undefined && isReservedEventName(data.eventName)) {
          throw invalidParams("eventName cannot use reserved prefix 'sp:'");
        }
        const existing = await triggers.get(agentId, triggerId);
        if (!existing) throw new RpcAppError(RpcErrorCode.AppNotFound, "Trigger not found");
        const resolvedMode = data.mode ?? existing.mode;
        const resolvedTarget =
          data.targetSessionId !== undefined ? data.targetSessionId : existing.targetSessionId;
        if (requiresTargetSession(resolvedMode, resolvedTarget)) {
          throw invalidParams("targetSessionId is required for existing_session mode");
        }
        const updated = await triggers.update(agentId, triggerId, data);
        if (!updated) throw new RpcAppError(RpcErrorCode.AppNotFound, "Trigger not found");
        return parseContract(schemas.triggerEntry, updated);
      };
    },
    "triggers.delete": (ctx) => {
      const triggers = ctx.triggers;
      return async (params) => {
        await triggers.delete(params.agentId, params.triggerId);
        return parseContract(schemas.okResponse, { ok: true });
      };
    },
    "triggers.run": (ctx) => {
      const triggers = ctx.triggers;
      return async (params) => {
        const entry = await triggers.get(params.agentId, params.triggerId);
        if (!entry) throw new RpcAppError(RpcErrorCode.AppNotFound, "Trigger not found");
        await triggers.runNow(params.agentId, params.triggerId);
        return parseContract(schemas.okResponse, { ok: true });
      };
    },
    "triggers.resetBinding": (ctx) => {
      const triggers = ctx.triggers;
      return async (params) => {
        const entry = await triggers.get(params.agentId, params.triggerId);
        if (!entry) throw new RpcAppError(RpcErrorCode.AppNotFound, "Trigger not found");
        if (entry.mode !== "reusable_session") {
          throw invalidParams("reset-binding only applies to reusable_session triggers");
        }
        const updated = await triggers.update(params.agentId, params.triggerId, {
          boundSessionId: undefined,
        });
        if (!updated) throw new RpcAppError(RpcErrorCode.AppNotFound, "Trigger not found");
        return parseContract(schemas.triggerEntry, updated);
      };
    },
    "triggers.logs": (ctx) => {
      const triggers = ctx.triggers;
      return async (params) =>
        parseContract(schemas.triggerLogListResponse, await triggers.getRecentLogs(params.agentId, params.limit));
    },
    "bus.emitTriggerEvent": (ctx) => {
      const triggers = ctx.triggers;
      return async (params) => {
        await triggers.onUserEvent(params.eventName, params.payload ?? "");
        return parseContract(schemas.okResponse, { ok: true });
      };
    },
  },
});
