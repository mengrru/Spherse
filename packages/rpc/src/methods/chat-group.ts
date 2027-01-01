import { parseContract, RpcErrorCode, schemas } from "@spherse/contracts";
import { classifyRunError } from "../chat/classify-run-error.js";
import { RpcAppError, type RpcConnectionState } from "../host/index.js";
import { toAppError } from "../host/errors.js";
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

async function withChatErrorCode<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const appError = toAppError(err);
    const baseData =
      typeof appError.data === "object" && appError.data !== null && !Array.isArray(appError.data)
        ? (appError.data as Record<string, unknown>)
        : undefined;
    const errorCode =
      typeof baseData?.errorCode === "string" ? baseData.errorCode : classifyRunError(err);
    throw new RpcAppError(appError.code, appError.message, {
      ...(baseData ?? {}),
      errorCode,
    });
  }
}

export const chatGroup = defineAppGroup({
  name: "rpc-chat",
  methods: {
    "chat.send": () => async (params, conn) => {
      const attachments = params.attachments ?? [];
      if (params.content.trim().length === 0 && attachments.length === 0) {
        throw new RpcAppError(
          RpcErrorCode.InvalidParams,
          "Invalid params for chat.send: content or attachments are required",
        );
      }
      const attachment = requireAttachment(conn, params);
      return withChatErrorCode(async () => {
        await attachment.sendMessage(params.content, attachments, params.clientId);
        return parseContract(schemas.okResponse, { ok: true });
      });
    },
    "chat.retry": () => async (params, conn) => {
      const attachment = requireAttachment(conn, params);
      return withChatErrorCode(async () => {
        await attachment.retryLastTurn();
        return parseContract(schemas.okResponse, { ok: true });
      });
    },
    "chat.withdraw": () => async (params, conn) => {
      const attachment = requireAttachment(conn, params);
      return withChatErrorCode(async () => {
        await attachment.withdrawLastTurn();
        return parseContract(schemas.okResponse, { ok: true });
      });
    },
    "chat.abort": () => async (params, conn) => {
      const attachment = requireAttachment(conn, params);
      return withChatErrorCode(async () => {
        try {
          await attachment.ready;
        } catch (err) {
          throw new RpcAppError(RpcErrorCode.AppInvalidState, "Session not ready", {
            errorCode: classifyRunError(err),
          });
        }
        attachment.abort();
        return parseContract(schemas.okResponse, { ok: true });
      });
    },
    "chat.resolveControlRequest": () => async (params, conn) => {
      const attachment = requireAttachment(conn, params);
      return withChatErrorCode(async () => {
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
      });
    },
  },
});
