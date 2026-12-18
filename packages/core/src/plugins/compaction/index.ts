import type { Component, Context } from "../../cordis.js";
import type { CompactionRequest, TurnEnd } from "../../services/session/events.js";
import { maybeCompactLog } from "./transform.js";

export const compactionPlugin = {
  name: "compaction",
  apply(ctx: Context) {
    const log = ctx.logger;
    ctx.on("agent/turn/after", (scope, turn: TurnEnd) => maybeCompactLog(turn, scope.sessionId, log, "post-turn"));
    ctx.on("agent/context/compact", (scope, request: CompactionRequest) =>
      maybeCompactLog(request, scope.sessionId, log, request.mode),
    );
  },
} satisfies Component;
