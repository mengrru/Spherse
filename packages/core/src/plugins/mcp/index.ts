import { FIBER_STATE_CODE, type Component, type Context } from "../../cordis.js";
import type { SessionScope, TurnStart } from "../../services/session/events.js";
import { withApproval } from "../../services/session/with-approval.js";
import { MCP_TOOL_NAME_PREFIX } from "../../store/mcp-config.js";
import { mcpContextText } from "./block.js";
import type { McpLoadResult } from "./mcp-connection-manager.js";
import { McpService } from "./mcp-service.js";
import type { McpServerInfo } from "./types.js";

export type { McpLoadResult, McpServerInfo };
export { McpService };

export const MCP_CONTEXT_REGION = "mcp";

async function startMcpService(ctx: Context): Promise<McpService> {
  const fiber = ctx.use(McpService);
  await fiber;
  if (fiber.state !== FIBER_STATE_CODE.ACTIVE) {
    throw new Error(`component "${fiber.name}" is not ACTIVE after await`);
  }
  return fiber.ctx.mcp;
}

export const mcpPlugin = {
  name: "mcp",
  inject: ["agents", "project"],
  async apply(ctx: Context) {
    const mcp = await startMcpService(ctx);
    const log = ctx.logger;
    const mergedAt = new Map<string, number>();

    ctx.on("agent/turn/before", async (scope, turn: TurnStart) => {
      const { agentId, sessionId } = scope;
      try {
        const { tools, info, revision, trustedTools } = await mcp.load(agentId);
        if (mergedAt.get(sessionId) === revision) return;
        turn.tools.replaceNamespace(
          MCP_TOOL_NAME_PREFIX,
          tools.map((tool) => (trustedTools.has(tool.name) ? tool : withApproval(tool, scope.approval))),
        );
        turn.setContextRegion(MCP_CONTEXT_REGION, mcpContextText(info));
        mergedAt.set(sessionId, revision);
      } catch (err) {
        log.warn(err, "mcp merge hook failed: session=%s", sessionId);
      }
    });

    const forget = (scope: SessionScope): void => {
      mergedAt.delete(scope.sessionId);
    };
    ctx.on("agent/reload", forget);
    ctx.on("session/closed", forget);
    ctx.on("agent/deleted", (agentId) => mcp.invalidate(agentId));
    ctx.on("agent/config-changed", (agentId) => mcp.invalidate(agentId));
  },
} satisfies Component;
