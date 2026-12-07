import { Type } from "@sinclair/typebox";
import { parseContract, schemas } from "@spherse/contracts";
import { defineProjectGroup, method } from "../registry/index.js";

export const debugGroup = defineProjectGroup({
  name: "rpc-debug",
  inject: ["sessions"],
  methods: {
    "debug.turnContext": method(
      Type.Object({ projectId: Type.String(), sessionId: Type.String() }),
      (ctx) => {
        const sessions = ctx.sessions;
        return (params) => parseContract(schemas.turnContextSnapshot, sessions.getTurnContext(params.sessionId));
      },
    ),
    "debug.sessionEvents": method(
      Type.Object({
        projectId: Type.String(),
        agentId: Type.String({ minLength: 1 }),
        sessionId: Type.String(),
      }),
      (ctx) => {
        const sessions = ctx.sessions;
        return async (params) =>
          parseContract(schemas.sessionEventLog, {
            sessionId: params.sessionId,
            events: await sessions.readSessionEventsAfter(
              params.agentId,
              params.sessionId,
              -1,
              Number.MAX_SAFE_INTEGER,
            ),
          });
      },
    ),
  },
});
