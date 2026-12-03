import type { Component, Context } from "../../cordis.js";
import type { TurnEnd } from "../../services/session/events.js";
import { maybeCompactLog } from "./transform.js";

export const compactionPlugin = {
  name: "compaction",
  apply(ctx: Context) {
    const log = ctx.logger;
    ctx.on("agent/turn/after", (scope, turn: TurnEnd) => maybeCompactLog(turn, scope.sessionId, log));
  },
} satisfies Component;
