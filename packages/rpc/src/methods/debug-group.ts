import { parseContract, schemas } from "@spherse/contracts";
import { defineProjectGroup } from "../registry/index.js";

export const debugGroup = defineProjectGroup({
  name: "rpc-debug",
  inject: ["sessions"],
  methods: {
    "debug.turnContext": (ctx) => {
      const sessions = ctx.sessions;
      return (params) => parseContract(schemas.turnContextSnapshot, sessions.getTurnContext(params.sessionId));
    },
    "debug.sessionEvents": (ctx) => {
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
  },
});
