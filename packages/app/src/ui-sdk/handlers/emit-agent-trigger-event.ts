import { registerAction } from "../registry";
import { isFeatureEnabled } from "../../lib/feature-registry";
import { useBusStore } from "../../stores/bus-store";

registerAction("emitAgentTriggerEvent", (params, ctx) => {
  if (!isFeatureEnabled("agent-trigger", ctx.featureEnv)) return;
  const { eventName, payload } = params as { eventName: string; payload?: string };
  if (!eventName?.trim()) return;
  useBusStore.getState().emitAgentTriggerEvent(ctx.projectId, eventName, payload);
});
