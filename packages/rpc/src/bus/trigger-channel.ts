import type { TriggerEventPayload, TriggerService } from "@spherse/core";
import { defineChannel } from "../registry/index.js";
import { disposeAll } from "./disposers.js";

type TriggerEventName = Parameters<TriggerService["on"]>[0];

const TRIGGER_EVENT_TYPES = [
  "trigger_triggered",
  "trigger_completed",
  "trigger_failed",
  "trigger_updated",
] as const satisfies readonly TriggerEventName[];

function buildTriggerPayload(type: TriggerEventName, payload: TriggerEventPayload) {
  switch (type) {
    case "trigger_triggered":
      return {
        agentId: payload.agentId,
        triggerId: payload.triggerId,
        eventName: payload.eventName,
        sessionId: payload.sessionId,
        triggeredAt: payload.triggeredAt!,
      };
    case "trigger_completed":
      return {
        agentId: payload.agentId,
        triggerId: payload.triggerId,
        sessionId: payload.sessionId!,
        status: "success" as const,
      };
    case "trigger_failed":
      return {
        agentId: payload.agentId,
        triggerId: payload.triggerId,
        error: payload.error!,
      };
    case "trigger_updated":
      return {
        agentId: payload.agentId,
        triggerId: payload.triggerId,
        trigger: payload.trigger,
      };
    default:
      return payload;
  }
}

export const busTriggerChannel = defineChannel({
  name: "bus-trigger-channel",
  inject: ["triggers"],
  optional: true,
  channel: "trigger",
  attach: (ctx, _config, emit) => {
    const triggers = ctx.triggers;
    return disposeAll(
      TRIGGER_EVENT_TYPES.map((type) =>
        triggers.on(type, (payload) => emit({ type, payload: buildTriggerPayload(type, payload) })),
      ),
    );
  },
});
