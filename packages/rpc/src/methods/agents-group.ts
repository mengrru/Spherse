import { parseContract, schemas } from "@spherse/contracts";
import { RpcAppError } from "../host/index.js";
import { defineProjectGroup } from "../registry/index.js";

export const agentsGroup = defineProjectGroup({
  name: "rpc-agents",
  inject: ["agents"],
  methods: {
    "agents.list": (ctx) => {
      const agents = ctx.agents;
      return async () =>
        parseContract(
          schemas.agentListResponse,
          agents.list().map(({ id, name, alias, slug, createdAt, memory }) => ({
            id,
            name,
            ...(alias !== undefined ? { alias } : {}),
            slug,
            ...(createdAt !== undefined ? { createdAt } : {}),
            memoryEnabled: memory?.enabled === true,
          })),
        );
    },
    "agents.get": (ctx) => {
      const agents = ctx.agents;
      return async (params) => {
        const profile = agents.getProfile(params.id);
        if (!profile) throw new RpcAppError(100, "Agent not found");
        return parseContract(schemas.agentProfile, profile);
      };
    },
    "agents.getRaw": (ctx) => {
      const agents = ctx.agents;
      return async (params) => {
        const raw = await agents.getRawContent(params.id);
        if (raw === null) throw new RpcAppError(100, "Agent not found");
        return parseContract(schemas.agentRawResponse, { content: raw });
      };
    },
    "agents.getTheme": (ctx) => {
      const agents = ctx.agents;
      return (params) => agents.getTheme(params.id);
    },
    "agents.create": (ctx) => {
      const agents = ctx.agents;
      return async (params) => {
        const profile = await agents.create(params.slugBase, params.content, params.themeContent);
        return parseContract(schemas.agentCreateResponse, { ok: true, id: profile.id });
      };
    },
    "agents.update": (ctx) => {
      const agents = ctx.agents;
      return async (params) => {
        const updated = await agents.update(params.id, params.content, params.themeContent);
        return parseContract(schemas.agentUpdateResponse, { ok: true, id: updated.id });
      };
    },
    "agents.delete": (ctx) => {
      const agents = ctx.agents;
      return async (params) => {
        await agents.delete(params.id);
        return parseContract(schemas.okResponse, { ok: true });
      };
    },
    "agents.getMcp": (ctx) => {
      const agents = ctx.agents;
      return async (params) => parseContract(schemas.agentMcpResponse, await agents.getMcp(params.id));
    },
    "agents.updateMcp": (ctx) => {
      const agents = ctx.agents;
      return async (params) =>
        parseContract(schemas.agentMcpResponse, await agents.updateMcp(params.id, { servers: params.servers }));
    },
  },
});
