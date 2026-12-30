import type { SendableAttachment } from "../types";
import { markRetrying } from "../model/entry-reducer";
import { lastWithdrawableUserEntry, planRetry } from "../model/group-derivations";
import type { UserEntry } from "../model/entry";
import type { SessionLink, SessionOutboundAttachment } from "./session-link";
import type { ChatSessionState } from "./session-state";

export interface OutboundHost {
  getSession(sessionId: string): ChatSessionState | undefined;
  updateSession(sessionId: string, updater: (session: ChatSessionState) => ChatSessionState): void;
  getLink(sessionId: string): SessionLink | undefined;
  consumeInitialMessage(sessionId: string): string | undefined;
}

export interface OutboundActions {
  sendMessage(sessionId: string, text: string, attachments?: SendableAttachment[]): boolean;
  sendInitialMessage(sessionId: string): void;
  retry(sessionId: string): void;
  withdrawLastTurn(sessionId: string): void;
  abort(sessionId: string): void;
  respondApproval(sessionId: string, requestId: string, approved: boolean): boolean;
  respondQuestion(sessionId: string, requestId: string, answer: string): boolean;
}

function createClientId(): string {
  return globalThis.crypto.randomUUID();
}

function toOutboundAttachment(item: SendableAttachment): SessionOutboundAttachment {
  if (item.type === "file") {
    return {
      type: "file",
      path: item.path,
      mimeType: item.mimeType,
      name: item.name,
      ...(item.size !== undefined ? { size: item.size } : {}),
    };
  }
  return {
    type: "image",
    path: item.path,
    mimeType: item.mimeType,
    ...(item.width !== undefined ? { width: item.width } : {}),
    ...(item.height !== undefined ? { height: item.height } : {}),
  };
}

export function createOutboundActions(host: OutboundHost): OutboundActions {
  function sendMessage(
    sessionId: string,
    text: string,
    attachmentsInput?: SendableAttachment[],
  ): boolean {
    const session = host.getSession(sessionId);
    if (!session) return false;
    const content = text.trim();
    const attachments =
      attachmentsInput && attachmentsInput.length > 0 ? attachmentsInput : undefined;
    if ((!content && !attachments) || session.streaming) return false;

    const link = host.getLink(sessionId);
    const canSend = link?.isOpen() ?? false;
    const clientId = createClientId();

    const entry: UserEntry = {
      kind: "user",
      id: clientId,
      text: content,
      clientId,
      optimistic: true,
      time: Date.now(),
      ...(attachments ? { attachments } : {}),
      ...(!canSend ? { sendFailed: true } : {}),
    };
    host.updateSession(sessionId, (current) => ({
      ...current,
      entries: [...current.entries, entry],
      ...(canSend ? { streaming: true } : {}),
    }));

    if (!canSend) return true;
    link!.send({
      type: "message",
      content,
      clientId,
      ...(attachments ? { attachments: attachments.map(toOutboundAttachment) } : {}),
    });
    return true;
  }

  return {
    sendMessage,

    sendInitialMessage(sessionId) {
      const session = host.getSession(sessionId);
      if (!session || session.initialMessageSent) return;
      const content = host.consumeInitialMessage(sessionId);
      if (!content) return;
      const clientId = createClientId();
      host.updateSession(sessionId, (current) => ({
        ...current,
        initialMessageSent: true,
        streaming: true,
        entries: [
          ...current.entries,
          {
            kind: "user",
            id: clientId,
            text: content,
            clientId,
            optimistic: true,
            time: Date.now(),
          },
        ],
      }));
      host.getLink(sessionId)?.send({ type: "message", content, clientId });
    },

    retry(sessionId) {
      const session = host.getSession(sessionId);
      const link = host.getLink(sessionId);
      if (!session || session.streaming || !link?.isOpen()) return;
      const plan = planRetry(session.entries);
      if (plan.kind === "none") return;
      if (plan.kind === "retry-last") {
        host.updateSession(sessionId, (current) => ({ ...markRetrying(current), streaming: true }));
        link.send({ type: "retry" });
        return;
      }
      host.updateSession(sessionId, (current) => ({
        ...current,
        entries: current.entries.slice(0, current.entries.length - plan.dropCount),
      }));
      sendMessage(sessionId, plan.content, plan.attachments);
    },

    withdrawLastTurn(sessionId) {
      const session = host.getSession(sessionId);
      if (!session || session.streaming) return;
      if (!lastWithdrawableUserEntry(session.entries)) return;
      const link = host.getLink(sessionId);
      if (!link?.isOpen()) return;
      host.updateSession(sessionId, (current) => ({ ...current, pendingWithdraw: true }));
      link.send({ type: "withdraw" });
    },

    abort(sessionId) {
      const session = host.getSession(sessionId);
      if (!session) return;
      host.getLink(sessionId)?.send({ type: "abort" });
      host.updateSession(sessionId, (current) => (
        current.streaming ? { ...current, streaming: false } : current
      ));
    },

    respondApproval(sessionId, requestId, approved) {
      const link = host.getLink(sessionId);
      if (!link?.isOpen()) return false;
      return link.send({
        type: "resolve_control_request",
        requestId,
        kind: "approval",
        approved,
      });
    },

    respondQuestion(sessionId, requestId, answer) {
      const link = host.getLink(sessionId);
      if (!link?.isOpen()) return false;
      return link.send({
        type: "resolve_control_request",
        requestId,
        kind: "question",
        answer,
      });
    },
  };
}
