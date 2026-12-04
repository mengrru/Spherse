import { defineChannels } from "../registry/define.js";
import { disposeAll } from "./disposers.js";

export const busAgentSessionChannels = defineChannels({
  name: "bus-agent-session-channels",
  channels: {
    agent: (ctx, _config, emit) =>
      disposeAll([
        ctx.on("agent/created", (profile) =>
          emit({ type: "agent_updated", payload: { agentId: profile.id, action: "created" } }),
        ),
        ctx.on("agent/updated", (profile) =>
          emit({ type: "agent_updated", payload: { agentId: profile.id, action: "updated" } }),
        ),
        ctx.on("agent/delete-completed", (agentId) =>
          emit({ type: "agent_updated", payload: { agentId, action: "deleted" } }),
        ),
      ]),
    session: (ctx, _config, emit) =>
      ctx.on("session/updated", (change) =>
        emit({
          type: "session_updated",
          payload: { agentId: change.agentId, sessionId: change.sessionId, action: change.action },
        }),
      ),
  },
});
