import type { Component, Context } from "../../cordis.js";
import { withApproval } from "../../services/session/with-approval.js";
import { createManageAgentTool, isManageAgentWriteAction } from "./tools/manage-agent.js";

export const agentMgmtPlugin = {
  name: "agent-mgmt",
  inject: ["agents"],
  apply(ctx: Context) {
    ctx.on("agent/tools", (scope, tools) => {
      tools.push(
        withApproval(
          createManageAgentTool(
            ctx.agents,
            {
              get names() {
                return scope.toolNames();
              },
            },
            scope.agentId,
          ),
          scope.approval,
          isManageAgentWriteAction,
        ),
      );
    });
  },
} satisfies Component;
