import { parseContract, schemas } from "@spherse/contracts";
import { defineProjectGroup } from "../registry/index.js";

export const mcpGroup = defineProjectGroup({
  name: "rpc-mcp",
  inject: ["mcp"],
  optional: true,
  methods: {
    "agents.getMcp": (ctx) => {
      const mcp = ctx.mcp;
      return async (params) => parseContract(schemas.agentMcpResponse, await mcp.getConfig(params.id));
    },
    "agents.updateMcp": (ctx) => {
      const mcp = ctx.mcp;
      return async (params) =>
        parseContract(schemas.agentMcpResponse, await mcp.updateConfig(params.id, { servers: params.servers }));
    },
  },
});
