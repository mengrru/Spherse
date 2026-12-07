import { Type } from "@sinclair/typebox";
import { parseContract, schemas } from "@spherse/contracts";
import { RpcAppError } from "../host/index.js";
import { defineProjectGroup, method, type ProjectGroupConfig } from "../registry/index.js";

export const sessionsGroup = defineProjectGroup({
  name: "rpc-sessions",
  inject: ["sessions"],
  methods: {
    "sessions.listProject": method(
      Type.Object({
        projectId: Type.String(),
        perPage: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
      }),
      (ctx) => {
        const sessions = ctx.sessions;
        return async (params) =>
          parseContract(schemas.projectSessionListResponse, {
            ok: true,
            ...(await sessions.listProjectSessions(params.perPage ?? 10)),
          });
      },
    ),
    "sessions.search": method(
      Type.Object({
        projectId: Type.String(),
        q: Type.String(),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
      }),
      (ctx) => {
        const sessions = ctx.sessions;
        return async (params) => {
          const q = params.q.trim();
          if (!q) return parseContract(schemas.sessionSearchResponse, { results: [] });
          return parseContract(schemas.sessionSearchResponse, {
            results: await sessions.searchProjectMessages(q, params.limit ?? 50),
          });
        };
      },
    ),
    "sessions.listByAgent": method(
      Type.Object({
        projectId: Type.String(),
        agentId: Type.String(),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
        offset: Type.Optional(Type.Integer({ minimum: 0 })),
      }),
      (ctx) => {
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
    ),
    "sessions.get": method(
      Type.Object({ projectId: Type.String(), agentId: Type.String(), sessionId: Type.String() }),
      (ctx) => {
        const sessions = ctx.sessions;
        return async (params) => {
          const session = await sessions.getSession(params.agentId, params.sessionId);
          if (!session) throw new RpcAppError(100, "Session not found");
          return parseContract(schemas.sessionInfo, session);
        };
      },
    ),
    "sessions.create": method(
      Type.Object({
        projectId: Type.String(),
        agentId: Type.String(),
        title: Type.Optional(Type.String({ minLength: 1 })),
      }),
      (ctx) => {
        const sessions = ctx.sessions;
        return async (params) => {
          const sessionId = await sessions.createSession(params.agentId, undefined, params.title);
          return parseContract(schemas.sessionCreateResponse, { sessionId });
        };
      },
    ),
    "sessions.messages": method(
      Type.Object({ projectId: Type.String(), agentId: Type.String(), sessionId: Type.String() }),
      (ctx) => {
        const sessions = ctx.sessions;
        return async (params) =>
          parseContract(
            schemas.sessionMessagesResponse,
            await sessions.getSessionHistory(params.agentId, params.sessionId),
          );
      },
    ),
    "sessions.messagesPage": method(
      Type.Object({
        projectId: Type.String(),
        agentId: Type.String(),
        sessionId: Type.String(),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
        before: Type.Optional(Type.Integer()),
      }),
      (ctx) => {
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
    ),
    "sessions.rename": method(
      Type.Object({
        projectId: Type.String(),
        agentId: Type.String(),
        sessionId: Type.String(),
        title: Type.String(),
      }),
      (ctx) => {
        const sessions = ctx.sessions;
        return async (params) =>
          parseContract(
            schemas.sessionInfo,
            await sessions.renameSession(params.agentId, params.sessionId, params.title),
          );
      },
    ),
    "sessions.delete": method(
      Type.Object({ projectId: Type.String(), agentId: Type.String(), sessionId: Type.String() }),
      (ctx) => {
        const sessions = ctx.sessions;
        return async (params) => {
          await sessions.delete(params.agentId, params.sessionId);
          return parseContract(schemas.okResponse, { ok: true });
        };
      },
    ),
    "sessions.status": method(
      Type.Object({ projectId: Type.String(), agentId: Type.String(), sessionId: Type.String() }),
      (ctx) => {
        const sessions = ctx.sessions;
        return async (params) =>
          parseContract(
            schemas.sessionStatus,
            await sessions.getSessionStatus(params.agentId, params.sessionId),
          );
      },
    ),
    "sessions.sendMessage": method(
      Type.Object({
        projectId: Type.String(),
        agentId: Type.String(),
        sessionId: Type.String(),
        content: Type.String({ minLength: 1 }),
      }),
      (_ctx, config: ProjectGroupConfig) => async (params) => {
        await config.chat.startDetachedRun(params.agentId, params.sessionId, params.content);
        return parseContract(schemas.okResponse, { ok: true });
      },
    ),
  },
});
