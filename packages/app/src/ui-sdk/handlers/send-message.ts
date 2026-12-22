import { RpcErrorCode } from "@spherse/contracts";
import { registerAction } from "../registry";
import { respond } from "../respond";
import { toast } from "sonner";
import { translate, normalizeLocale } from "@spherse/i18n";
import { useChatSessionStore } from "../../features/chat/runtime/session-store";
import { useSettingsStore } from "../../stores/settings-store";
import { isRpcError } from "../../lib/rpc/errors";
import { openChat } from "./open-chat";
import { ensureProjectSession } from "../../queries/project";

registerAction("sendMessage", async (params, ctx) => {
  const { sessionId, message, open, float } = params as {
    sessionId: string;
    message: string;
    open?: boolean;
    float?: boolean;
  };
  if (!sessionId || typeof sessionId !== "string" || !message || typeof message !== "string") {
    respond(ctx, false, { error: "bad_request" });
    return;
  }

  const session = await ensureProjectSession(ctx.projectId, ctx.rpc, sessionId).catch(() => null);
  if (!session) {
    const locale = normalizeLocale(useSettingsStore.getState().locale);
    toast.error(translate(locale, "ui-sdk.sessionNotFound"));
    respond(ctx, false, { error: "session_not_found" });
    return;
  }

  const { sendMessage: wsSend, sessions: wsSessions } = useChatSessionStore.getState();

  if (wsSessions[sessionId]?.streaming) {
    respond(ctx, false, { error: "session_busy" });
  } else if (wsSend(sessionId, message)) {
    respond(ctx, true);
  } else if (!ctx.rpc) {
    respond(ctx, false, { error: "send_failed" });
  } else {
    try {
      await ctx.rpc.call("sessions.sendMessage", {
        agentId: session.agentId,
        sessionId,
        content: message,
      });
      respond(ctx, true);
    } catch (err) {
      respond(ctx, false, {
        error: isRpcError(err, RpcErrorCode.AppInvalidState) ? "session_busy" : "send_failed",
      });
    }
  }

  if (open === false) return;
  openChat(ctx, sessionId, float);
});
