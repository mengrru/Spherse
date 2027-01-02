import { Type, type Static } from "@sinclair/typebox";
import { parseContract } from "./common.js";
import { schemas as cloudSyncSchemas } from "./cloud-sync.js";
import { triggerEntry } from "./trigger.js";

const triggerTriggeredPayload = Type.Object({
  agentId: Type.String(),
  triggerId: Type.String(),
  eventName: Type.Optional(Type.String()),
  sessionId: Type.Optional(Type.String()),
  triggeredAt: Type.Number(),
});

const triggerCompletedPayload = Type.Object({
  agentId: Type.String(),
  triggerId: Type.String(),
  sessionId: Type.String(),
  status: Type.Literal("success"),
});

const triggerFailedPayload = Type.Object({
  agentId: Type.String(),
  triggerId: Type.String(),
  error: Type.String(),
});

const triggerUpdatedPayload = Type.Object({
  agentId: Type.String(),
  triggerId: Type.String(),
  trigger: Type.Optional(triggerEntry),
});

const agentUpdatedPayload = Type.Object({
  agentId: Type.String(),
  action: Type.Union([Type.Literal("created"), Type.Literal("updated"), Type.Literal("deleted")]),
});
export type AgentUpdatedEvent = Static<typeof agentUpdatedPayload>;

const sessionUpdatedPayload = Type.Object({
  agentId: Type.String(),
  sessionId: Type.String(),
  action: Type.Union([Type.Literal("created"), Type.Literal("updated"), Type.Literal("deleted")]),
});
export type SessionUpdatedEvent = Static<typeof sessionUpdatedPayload>;

export const fsWatchChangeEvent = Type.Object({
  eventType: Type.Union([Type.Literal("rename"), Type.Literal("change")]),
  path: Type.String(),
});
export type FsWatchChangeEvent = Static<typeof fsWatchChangeEvent>;

export const debugLogEvent = Type.Object({
  line: Type.String(),
});
export type DebugLogEvent = Static<typeof debugLogEvent>;

export const syncPulledEvent = Type.Object({
  paths: Type.Array(Type.String()),
  headRevision: Type.Integer({ minimum: 0 }),
});
export type SyncPulledEvent = Static<typeof syncPulledEvent>;

export const syncBusEvent = Type.Union([
  Type.Object({
    type: Type.Literal("status"),
    payload: cloudSyncSchemas.syncStatusSnapshot,
  }),
  Type.Object({
    type: Type.Literal("pulled"),
    payload: syncPulledEvent,
  }),
]);
export type SyncBusEvent = Static<typeof syncBusEvent>;

const triggerServerEvent = Type.Union([
  Type.Object({
    type: Type.Literal("trigger_triggered"),
    ...triggerTriggeredPayload.properties,
  }),
  Type.Object({
    type: Type.Literal("trigger_completed"),
    ...triggerCompletedPayload.properties,
  }),
  Type.Object({
    type: Type.Literal("trigger_failed"),
    ...triggerFailedPayload.properties,
  }),
  Type.Object({
    type: Type.Literal("trigger_updated"),
    ...triggerUpdatedPayload.properties,
  }),
]);

export const schemas = {
  triggerTriggeredPayload,
  triggerCompletedPayload,
  triggerFailedPayload,
  triggerUpdatedPayload,
  agentUpdatedPayload,
  sessionUpdatedPayload,
  fsWatchChangeEvent,
  debugLogEvent,
  syncPulledEvent,
  syncBusEvent,
  triggerServerEvent,
} as const;

export type TriggerServerEvent = Static<typeof triggerServerEvent>;

export function parseTriggerServerEvent(payload: unknown): TriggerServerEvent {
  return parseContract(triggerServerEvent, payload);
}
