import { parseContract, RpcErrorCode, schemas } from "@spherse/contracts";
import { RpcAppError } from "../host/index.js";
import { defineProjectGroup } from "../registry/index.js";

export const sessionsGroup = defineProjectGroup({
  name: "rpc-sessions",
  inject: ["sessions"],
  methods: {
    "sessions.listProject": (ctx) => {
      const sessions = ctx.sessions;
      return async (params) =>
        parseContract(schemas.projectSessionListResponse, {
          ok: true,
          ...(await sessions.listProjectSessions(params.perPage ?? 10)),
        });
    },
    "sessions.search": (ctx) => {
      const sessions = ctx.sessions;
      return async (params) => {
        const q = params.q.trim();
        if (!q) return parseContract(schemas.sessionSearchResponse, { results: [] });
        return parseContract(schemas.sessionSearchResponse, {
          results: await sessions.searchProjectMessages(q, params.limit ?? 50),
        });
      };
    },
    "sessions.listByAgent": (ctx) => {
      const sessions = ctx.sessions;
      return async (params) => {
        if (params.limit !== undefined) {
          return parseContract(
            schemas.sessionListPageResponse,
            await sessions.listSessionsPage(params.agentId, params.limit, params.offset ?? 0),
          );
        }
        return parseContract(schemas.sessionListResponse, await sessions.listSessions(params.agentId));
      };
    },
    "sessions.get": (ctx) => {
      const sessions = ctx.sessions;
      return async (params) => {
        const session = await sessions.getSession(params.agentId, params.sessionId);
        if (!session) throw new RpcAppError(RpcErrorCode.AppNotFound, "Session not found");
        return parseContract(schemas.sessionInfo, session);
      };
    },
    "sessions.create": (ctx) => {
      const sessions = ctx.sessions;
      return async (params) => {
        const sessionId = await sessions.createSession(params.agentId, undefined, params.title);
        return parseContract(schemas.sessionCreateResponse, { sessionId });
      };
    },
    "sessions.messages": (ctx) => {
      const sessions = ctx.sessions;
      return async (params) =>
        parseContract(
          schemas.sessionMessagesResponse,
          await sessions.getSessionHistory(params.agentId, params.sessionId),
        );
    },
    "sessions.messagesPage": (ctx) => {
      const sessions = ctx.sessions;
      return async (params) =>
        parseContract(
          schemas.sessionMessagesPageResponse,
          await sessions.getRecentSessionHistory(
            params.agentId,
            params.sessionId,
            params.limit ?? 20,
            params.before,
          ),
        );
    },
    "sessions.rename": (ctx) => {
      const sessions = ctx.sessions;
      return async (params) =>
        parseContract(
          schemas.sessionInfo,
          await sessions.renameSession(params.agentId, params.sessionId, params.title),
        );
    },
    "sessions.delete": (ctx) => {
      const sessions = ctx.sessions;
      return async (params) => {
        await sessions.delete(params.agentId, params.sessionId);
        return parseContract(schemas.okResponse, { ok: true });
      };
    },
    "sessions.status": (ctx) => {
      const sessions = ctx.sessions;
      return async (params) =>
        parseContract(
          schemas.sessionStatus,
          await sessions.getSessionStatus(params.agentId, params.sessionId),
        );
    },
    "sessions.sendMessage": (_ctx, config) => async (params) => {
      await config.chat.startDetachedRun(params.agentId, params.sessionId, params.content);
      return parseContract(schemas.okResponse, { ok: true });
    },
  },
});
