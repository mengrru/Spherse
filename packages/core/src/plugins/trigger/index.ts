import { FIBER_STATE_CODE, type Component, type Context } from "../../cordis.js";
import { withApproval } from "../../services/session/with-approval.js";
import { createEmitTriggerEventTool } from "./emit-trigger-event.js";
import {
  createManageTriggerTool,
  isManageTriggerWriteAction,
  type ManageTriggerDetails,
} from "./manage-trigger.js";
import { TriggerService } from "./trigger-service.js";

export type { TriggerEventName, TriggerEventPayload, TriggerManager } from "./trigger-manager.js";
export type { ManageTriggerDetails };
export { TriggerService };

async function startTriggerService(ctx: Context): Promise<TriggerService> {
  const fiber = ctx.use(TriggerService);
  await fiber;
  if (fiber.state !== FIBER_STATE_CODE.ACTIVE) {
    throw new Error(`component "${fiber.name}" is not ACTIVE after await`);
  }
  return fiber.ctx.triggers;
}

export const triggerPlugin = {
  name: "trigger",
  inject: ["agents", "project", "sessions"],
  async apply(ctx: Context) {
    const triggers = await startTriggerService(ctx);
    const agents = ctx.agents;

    ctx.on("agent/tools", (scope, tools) => {
      tools.push(
        createEmitTriggerEventTool(triggers),
        withApproval(
          createManageTriggerTool(triggers, agents, scope.agentId),
          scope.approval,
          isManageTriggerWriteAction,
        ),
      );
    });
    ctx.on("agent/deleted", (agentId) => triggers.deleteAllForAgent(agentId));
  },
} satisfies Component;
