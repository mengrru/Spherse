import { parseContract, RpcErrorCode, schemas } from "@spherse/contracts";
import { RpcAppError, type RpcConnectionState } from "../host/index.js";
import type { ChatAttachment } from "../host/ports.js";
import { defineAppGroup } from "../registry/index.js";

function requireAttachment(
  conn: RpcConnectionState,
  params: { projectId: string; agentId: string; sessionId: string },
): ChatAttachment {
  const attachment = conn.chatAttachment(params.projectId, params.agentId, params.sessionId);
  if (!attachment) {
    throw new RpcAppError(RpcErrorCode.AppInvalidState, "Not subscribed to session", {
      code: "not_subscribed",
    });
  }
  return attachment;
}

export const chatGroup = defineAppGroup({
  name: "rpc-chat",
  methods: {
    "chat.send": () => async (params, conn) => {
      const attachment = requireAttachment(conn, params);
      await attachment.sendMessage(params.content, params.attachments ?? [], params.clientId);
      return parseContract(schemas.okResponse, { ok: true });
    },
    "chat.retry": () => async (params, conn) => {
      const attachment = requireAttachment(conn, params);
      await attachment.retryLastTurn();
      return parseContract(schemas.okResponse, { ok: true });
    },
    "chat.withdraw": () => async (params, conn) => {
      const attachment = requireAttachment(conn, params);
      await attachment.withdrawLastTurn();
      return parseContract(schemas.okResponse, { ok: true });
    },
    "chat.abort": () => async (params, conn) => {
      const attachment = requireAttachment(conn, params);
      try {
        await attachment.ready;
      } catch {
        throw new RpcAppError(RpcErrorCode.AppInvalidState, "Session not ready");
      }
      attachment.abort();
      return parseContract(schemas.okResponse, { ok: true });
    },
    "chat.resolveControlRequest": () => async (params, conn) => {
      const attachment = requireAttachment(conn, params);
      if (params.kind === "approval") {
        await attachment.resolveControlRequest(params.requestId, {
          approved: params.approved,
          reason: params.reason,
        });
      } else {
        await attachment.resolveControlRequest(params.requestId, {
          answer: params.answer,
          timedOut: false,
        });
      }
      return parseContract(schemas.okResponse, { ok: true });
    },
  },
});
