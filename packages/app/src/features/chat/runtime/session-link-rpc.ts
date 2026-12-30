import { chatScope, ErrorEventCode, RpcErrorCode } from "@spherse/contracts";
import { RpcCallError, type RpcClient, type RpcCloseReason } from "@spherse/rpc";
import type { SessionLink, SessionLinkHandlers, SessionLinkParams } from "./session-link";
import { decodeServerFrame } from "./decode";

function isNotSubscribedError(err: unknown): boolean {
  if (!(err instanceof RpcCallError) || err.code !== RpcErrorCode.AppInvalidState) return false;
  if (
    typeof err.data === "object" &&
    err.data !== null &&
    (err.data as { code?: unknown }).code === "not_subscribed"
  ) {
    return true;
  }
  return err.message === "Not subscribed to session";
}

const VALID_ERROR_EVENT_CODES = new Set<string>(Object.values(ErrorEventCode));

function readChatErrorCode(err: unknown): ErrorEventCode | undefined {
  if (!(err instanceof RpcCallError) || typeof err.data !== "object" || err.data === null) {
    return undefined;
  }
  const candidate = (err.data as { errorCode?: unknown }).errorCode;
  return typeof candidate === "string" && VALID_ERROR_EVENT_CODES.has(candidate)
    ? (candidate as ErrorEventCode)
    : undefined;
}

type SubscribeOutcome = "open" | "suppressed-close" | "errored" | "stale";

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
  let inFlightSubscribe: Promise<SubscribeOutcome> | null = null;
  let removeEvent: (() => void) | undefined;
  let removeReopen: (() => void) | undefined;
  let removeClosed: (() => void) | undefined;

  const scopeOf = (): string => {
    const params = getParams();
    return chatScope(params.projectId, params.agentId, params.sessionId);
  };

  const emitError = (message: string, code?: ErrorEventCode): void => {
    handlers.onFrame(
      decodeServerFrame({
        type: "error",
        message,
        ...(code !== undefined ? { code } : {}),
      }),
    );
  };

  const emitState = (
    state: "connecting" | "open" | "closed" | "failed" | "fatal",
    closeCode?: number,
  ): void => {
    handlers.onStateChange({ state, attempt: 0, delayMs: 0, closeCode });
  };

  const subscribe = (): Promise<SubscribeOutcome> => {
    const gen = ++subGen;
    emitState("connecting");
    const rpc = boundRpc ?? getRpc();
    const since = handlers.getSince();
    const pending: Promise<SubscribeOutcome> = rpc
      .subscribe(scopeOf(), since !== undefined ? { since } : {})
      .then(
        (): SubscribeOutcome => {
          if (disposed || gen !== subGen) return "stale";
          terminalReason = null;
          open = true;
          handlers.onOpen(since);
          emitState("open");
          return "open";
        },
        (err: unknown): SubscribeOutcome => {
          if (disposed || gen !== subGen) return "stale";
          if (open) {
            open = false;
            handlers.onClose();
          }
          if (terminalReason === "closed") {
            emitState("closed");
            return "suppressed-close";
          }
          emitError(
            err instanceof Error ? err.message : "subscribe failed",
            readChatErrorCode(err),
          );
          if (terminalReason !== null) return "errored";
          const closeInfo = rpc.getCloseInfo();
          if (closeInfo && (closeInfo.reason === "failed" || closeInfo.reason === "fatal")) {
            terminalReason = closeInfo.reason;
            emitState(closeInfo.reason, closeInfo.closeCode);
            return "errored";
          }
          emitState("closed");
          return "errored";
        },
      )
      .finally(() => {
        if (inFlightSubscribe === pending) {
          inFlightSubscribe = null;
        }
      });
    inFlightSubscribe = pending;
    return pending;
  };

  const waitForInFlightSubscribe = async (): Promise<SubscribeOutcome> => {
    let last: SubscribeOutcome = open ? "open" : "stale";
    while (!disposed && inFlightSubscribe !== null) {
      last = await inFlightSubscribe;
    }
    if (disposed) return "stale";
    return open ? "open" : last;
  };

  const sendCall = (method: string, params: Record<string, unknown>): void => {
    void (async () => {
      if (inFlightSubscribe !== null) {
        const outcome = await waitForInFlightSubscribe();
        if (outcome !== "open") {
          if (!disposed && outcome === "suppressed-close") {
            emitError(`${method} failed`);
          }
          return;
        }
      }
      if (disposed) return;
      const rpc = boundRpc ?? getRpc();
      try {
        await rpc.call(method, params);
      } catch (err: unknown) {
        if (disposed) return;
        if (!isNotSubscribedError(err)) {
          emitError(
            err instanceof Error ? err.message : `${method} failed`,
            readChatErrorCode(err),
          );
          return;
        }
        console.warn("[chat-session-link] call hit not_subscribed; resubscribing and retrying once", {
          method,
          scope: scopeOf(),
        });
        if (terminalReason !== null) {
          emitError(
            err instanceof Error ? err.message : `${method} failed`,
            readChatErrorCode(err),
          );
          return;
        }
        if (inFlightSubscribe === null) {
          if (open) {
            open = false;
            handlers.onClose();
          }
          void subscribe();
        }
        const outcome = await waitForInFlightSubscribe();
        if (outcome !== "open") {
          if (!disposed && outcome === "suppressed-close") {
            emitError(err instanceof Error ? err.message : `${method} failed`);
          }
          return;
        }
        try {
          await (boundRpc ?? getRpc()).call(method, params);
        } catch (retryErr: unknown) {
          if (disposed) return;
          if (isNotSubscribedError(retryErr)) {
            if (open) {
              open = false;
              handlers.onClose();
            }
            emitState("closed");
          }
          emitError(
            retryErr instanceof Error ? retryErr.message : `${method} failed`,
            readChatErrorCode(retryErr),
          );
        }
      }
    })();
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
        void subscribe();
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
      if (existingClose?.reason === "closed") {
        terminalReason = "closed";
        emitState("connecting");
        void rpc
          .connect()
          .then(() => {
            if (disposed || open || inFlightSubscribe !== null) return;
            void subscribe();
          })
          .catch(() => {
            if (disposed || open || inFlightSubscribe !== null) return;
            const info = rpc.getCloseInfo();
            if (info) {
              terminalReason = info.reason;
              emitState(info.reason, info.closeCode);
            } else {
              emitState("closed");
            }
          });
        return;
      }
      void rpc.connect().catch(() => {});
      void subscribe();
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
      if (open) {
        open = false;
        handlers.onClose();
      }
      rpc.unsubscribe(scopeOf());
      void subscribe();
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
      subGen += 1;
      inFlightSubscribe = null;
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
