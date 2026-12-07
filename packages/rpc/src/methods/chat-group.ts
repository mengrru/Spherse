import { Type } from "@sinclair/typebox";
import { parseContract, schemas } from "@spherse/contracts";
import { RpcAppError, type RpcConnectionState } from "../host/index.js";
import type { ChatAttachment } from "../host/ports.js";
import { defineAppGroup, method } from "../registry/index.js";

function requireAttachment(
  conn: RpcConnectionState,
  params: { projectId: string; agentId: string; sessionId: string },
): ChatAttachment {
  const attachment = conn.chatAttachment(params.projectId, params.agentId, params.sessionId);
  if (!attachment) throw new RpcAppError(102, "Not subscribed to session");
  return attachment;
}

const sessionRef = {
  projectId: Type.String(),
  agentId: Type.String(),
  sessionId: Type.String(),
};

export const chatGroup = defineAppGroup({
  name: "rpc-chat",
  methods: {
    "chat.send": method(
      Type.Object({
        ...sessionRef,
        content: Type.String({ minLength: 1 }),
        clientId: Type.Optional(Type.String()),
        attachments: Type.Optional(
          Type.Array(
            Type.Object({
              type: Type.String(),
              path: Type.String(),
              mimeType: Type.String(),
            }),
          ),
        ),
      }),
      () => async (params, conn) => {
        const attachment = requireAttachment(conn, params);
        await attachment.sendMessage(params.content, params.attachments ?? [], params.clientId);
        return parseContract(schemas.okResponse, { ok: true });
      },
    ),
    "chat.retry": method(Type.Object({ ...sessionRef }), () => async (params, conn) => {
      const attachment = requireAttachment(conn, params);
      await attachment.retryLastTurn();
      return parseContract(schemas.okResponse, { ok: true });
    }),
    "chat.withdraw": method(Type.Object({ ...sessionRef }), () => async (params, conn) => {
      const attachment = requireAttachment(conn, params);
      await attachment.withdrawLastTurn();
      return parseContract(schemas.okResponse, { ok: true });
    }),
    "chat.abort": method(Type.Object({ ...sessionRef }), () => async (params, conn) => {
      const attachment = requireAttachment(conn, params);
      try {
        await attachment.ready;
      } catch {
        throw new RpcAppError(102, "Session not ready");
      }
      attachment.abort();
      return parseContract(schemas.okResponse, { ok: true });
    }),
    "chat.resolveControlRequest": method(
      Type.Intersect([
        Type.Object({ ...sessionRef, requestId: Type.String() }),
        Type.Union([
          Type.Object({ kind: Type.Literal("approval"), approved: Type.Boolean(), reason: Type.Optional(Type.String()) }),
          Type.Object({ kind: Type.Literal("question"), answer: Type.String({ minLength: 1 }) }),
        ]),
      ]),
      () => async (params, conn) => {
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
    ),
  },
});
