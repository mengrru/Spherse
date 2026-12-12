import { Service, type Context } from "../../cordis.js";
import { loggerOf } from "../../logger.js";
import type { AgentsService } from "../../services/agents/agents-service.js";
import type { AgentMcpConfig } from "../../store/mcp-config.js";
import { McpConnectionManager, type McpLoadResult } from "./mcp-connection-manager.js";

export class McpService extends Service {
  static inject = ["agents", "project"];

  private readonly agents: AgentsService;
  private readonly manager: McpConnectionManager;

  constructor(ctx: Context) {
    super(ctx, "mcp");
    this.agents = ctx.agents;
    const logger = loggerOf(ctx);
    this.manager = new McpConnectionManager(logger, undefined, async (agentId) => {
      const store = this.agents.get(agentId);
      if (!store) return [];
      try {
        return (await store.mcp.getConfig()).servers;
      } catch (err) {
        logger.warn({ err, agentId }, "failed to load agent mcp config");
        return [];
      }
    });
    ctx.effect(() => () => this.manager.closeAll());
  }

  getConfig(agentId: string): Promise<AgentMcpConfig> {
    return this.agents.getMcp(agentId);
  }

  updateConfig(
    agentId: string,
    config: { servers: ReadonlyArray<Record<string, unknown>> },
  ): Promise<AgentMcpConfig> {
    return this.agents.updateMcp(agentId, config);
  }

  load(agentId: string): Promise<McpLoadResult> {
    return this.manager.load(agentId);
  }

  revision(agentId: string): number {
    return this.manager.revision(agentId);
  }

  async invalidate(agentId: string): Promise<void> {
    await this.manager.invalidate(agentId);
  }
}

declare module "cordis" {
  interface Context {
    mcp: McpService;
  }
}
