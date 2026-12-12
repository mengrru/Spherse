import { chatScope } from "@spherse/contracts";
import type { RpcClient, RpcCloseReason } from "@spherse/rpc";
import type { SessionLink, SessionLinkHandlers, SessionLinkParams } from "./session-link";
import { decodeServerFrame } from "./decode";

export function createRpcSessionLink(
  getParams: () => SessionLinkParams,
  handlers: SessionLinkHandlers,
  getRpc: () => RpcClient,
): SessionLink {
  let open = false;
  let disposed = false;
  let boundRpc: RpcClient | null = null;
  let terminalReason: RpcCloseReason | null = null;
  let subGen = 0;
  let removeEvent: (() => void) | undefined;
  let removeReopen: (() => void) | undefined;
  let removeClosed: (() => void) | undefined;

  const scopeOf = (): string => {
    const params = getParams();
    return chatScope(params.projectId, params.agentId, params.sessionId);
  };

  const emitError = (message: string): void => {
    handlers.onFrame(decodeServerFrame({ type: "error", message }));
  };

  const emitState = (
    state: "connecting" | "open" | "closed" | "failed" | "fatal",
    closeCode?: number,
  ): void => {
    handlers.onStateChange({ state, attempt: 0, delayMs: 0, closeCode });
  };

  const subscribe = (): void => {
    const gen = ++subGen;
    emitState("connecting");
    const rpc = boundRpc ?? getRpc();
    const since = handlers.getSince();
    rpc
      .subscribe(scopeOf(), since !== undefined ? { since } : {})
      .then(() => {
        if (disposed || gen !== subGen) return;
        terminalReason = null;
        open = true;
        handlers.onOpen(since);
        emitState("open");
      })
      .catch((err: unknown) => {
        if (disposed || gen !== subGen) return;
        emitError(err instanceof Error ? err.message : "subscribe failed");
        if (open) {
          open = false;
          handlers.onClose();
        }
        if (terminalReason !== null) return;
        const closeInfo = rpc.getCloseInfo();
        if (closeInfo && (closeInfo.reason === "failed" || closeInfo.reason === "fatal")) {
          terminalReason = closeInfo.reason;
          emitState(closeInfo.reason, closeInfo.closeCode);
          return;
        }
        emitState("closed");
      });
  };

  const sendCall = (method: string, params: Record<string, unknown>): void => {
    void (boundRpc ?? getRpc())
      .call(method, params)
      .catch((err: unknown) => {
        emitError(err instanceof Error ? err.message : `${method} failed`);
      });
  };

  return {
    connect: () => {
      const rpc = getRpc();
      boundRpc = rpc;
      const existingClose = rpc.getCloseInfo();
      terminalReason =
        existingClose && (existingClose.reason === "failed" || existingClose.reason === "fatal")
          ? existingClose.reason
          : null;
      removeEvent?.();
      removeEvent = rpc.onEvent(scopeOf(), (event) => {
        handlers.onFrame(decodeServerFrame(event.payload));
      });
      removeReopen?.();
      removeReopen = rpc.onReopen(() => {
        if (disposed) return;
        terminalReason = null;
        if (open) {
          open = false;
          handlers.onClose();
        }
        subscribe();
      });
      removeClosed?.();
      removeClosed = rpc.onClosed((info) => {
        if (disposed) return;
        const reason: RpcCloseReason = info?.reason ?? "closed";
        terminalReason = reason;
        if (open) {
          open = false;
          handlers.onClose();
        }
        emitState(reason, info?.closeCode);
      });
      if (existingClose && (existingClose.reason === "failed" || existingClose.reason === "fatal")) {
        emitState(existingClose.reason, existingClose.closeCode);
        return;
      }
      void rpc.connect().catch(() => {});
      subscribe();
    },
    reconnect: () => {
      if (disposed) return;
      const rpc = boundRpc ?? getRpc();
      if (terminalReason !== null) {
        const priorReason = terminalReason;
        emitState("connecting");
        void rpc.reconnect().catch(() => {
          if (disposed || terminalReason === null) return;
          const info = rpc.getCloseInfo();
          const nextReason = info?.reason ?? priorReason;
          terminalReason = nextReason;
          emitState(nextReason, info?.closeCode);
        });
        return;
      }
      rpc.unsubscribe(scopeOf());
      subscribe();
    },
    probe: () => {
      (boundRpc ?? getRpc()).probe();
    },
    send: (message) => {
      if (disposed) return false;
      const { projectId, agentId, sessionId } = getParams();
      const base = { projectId, agentId, sessionId };
      switch (message.type) {
        case "message":
          sendCall("chat.send", {
            ...base,
            content: message.content,
            ...(message.attachments !== undefined ? { attachments: message.attachments } : {}),
            ...(message.clientId !== undefined ? { clientId: message.clientId } : {}),
          });
          return true;
        case "retry":
          sendCall("chat.retry", { ...base });
          return true;
        case "withdraw":
          sendCall("chat.withdraw", { ...base });
          return true;
        case "abort":
          sendCall("chat.abort", { ...base });
          return true;
        case "resolve_control_request":
          if (message.kind === "question") {
            sendCall("chat.resolveControlRequest", {
              ...base,
              requestId: message.requestId,
              kind: "question",
              answer: message.answer,
            });
          } else {
            sendCall("chat.resolveControlRequest", {
              ...base,
              requestId: message.requestId,
              kind: "approval",
              approved: message.approved,
              ...(message.reason !== undefined ? { reason: message.reason } : {}),
            });
          }
          return true;
      }
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      open = false;
      removeEvent?.();
      removeReopen?.();
      removeClosed?.();
      boundRpc?.unsubscribe(scopeOf());
      boundRpc = null;
    },
    isOpen: () => open,
  };
}
