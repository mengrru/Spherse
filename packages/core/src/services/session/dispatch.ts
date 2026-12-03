import type { Context } from "../../cordis.js";
import type { SessionsService } from "../sessions/sessions-service.js";
import type {
  SessionScope,
  ToolCallView,
  ToolResultView,
  ToolVeto,
  TurnEnd,
  TurnStart,
} from "./events.js";

export class SessionEvents {
  constructor(
    private readonly ctx: Context,
    private readonly sessions: SessionsService,
    private readonly log: Context["logger"],
  ) {}

  turnStart(scope: SessionScope, turn: TurnStart): Promise<void> {
    return this.ctx.parallel(this.sessions, "agent/turn/before", scope, turn);
  }

  turnEnd(scope: SessionScope, turn: TurnEnd): Promise<void> {
    return this.ctx.parallel(this.sessions, "agent/turn/after", scope, turn);
  }

  toolBefore(scope: SessionScope, call: ToolCallView): Promise<ToolVeto | undefined> {
    return this.ctx.waterfall(this.sessions, "agent/tool/before", scope, call, async () => undefined);
  }

  toolAfter(scope: SessionScope, result: ToolResultView): void {
    void this.ctx.parallel(this.sessions, "agent/tool/after", scope, result).catch((err: unknown) => {
      this.log.error(err);
    });
  }

  reload(scope: SessionScope): void {
    void this.ctx.parallel(this.sessions, "agent/reload", scope).catch((err: unknown) => {
      this.log.error(err);
    });
  }
}
