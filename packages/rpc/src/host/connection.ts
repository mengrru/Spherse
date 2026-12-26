import type { OpenProjectHandle } from "@spherse/core";
import {
  chatScope,
  parseBusScope,
  parseChatScope,
  parseRpcClientFrame,
  RpcErrorCode,
  type RpcEventFrame,
  type RpcServerFrame,
} from "@spherse/contracts";
import type { RpcDispatcher } from "./dispatcher.js";
import { RpcAppError, toAppError } from "./errors.js";
import { classifyRunError } from "../chat/classify-run-error.js";
import type { ChatAttachment, RpcBusSource, RpcChatHub, RpcLogger } from "./ports.js";

function toChatEventFrame(scope: string, ev: unknown): RpcEventFrame {
  const e = ev as { type?: unknown; time?: unknown };
  return {
    type: "event",
    scope,
    event: typeof e.type === "string" ? e.type : "unknown",
    payload: ev,
    ts: typeof e.time === "number" ? e.time : Date.now(),
  };
}

export interface RpcSocket {
  send(data: string): void;
}

export interface RpcResolvedProject {
  readonly handle: Pick<OpenProjectHandle, "sessions">;
}

export interface RpcConnectionHandlerOptions {
  hub: RpcChatHub;
  resolveProject(projectId: string): RpcResolvedProject | undefined;
  bus: RpcBusSource;
  logger: RpcLogger;
}

export class RpcConnectionHandler {
  private readonly subscriptions = new Map<string, ChatAttachment>();
  private readonly busDetaches = new Map<string, () => void>();
  private readonly socket: RpcSocket;
  private readonly dispatcher: RpcDispatcher;
  private readonly hub: RpcChatHub;
  private readonly resolveProject: RpcConnectionHandlerOptions["resolveProject"];
  private readonly bus: RpcBusSource;
  private readonly logger: RpcLogger;
  private closed = false;

  constructor(
    socket: RpcSocket,
    dispatcher: RpcDispatcher,
    options: RpcConnectionHandlerOptions,
  ) {
    this.socket = socket;
    this.dispatcher = dispatcher;
    this.hub = options.hub;
    this.resolveProject = options.resolveProject;
    this.bus = options.bus;
    this.logger = options.logger;
  }

  chatAttachment(projectId: string, agentId: string, sessionId: string): ChatAttachment | undefined {
    return this.subscriptions.get(chatScope(projectId, agentId, sessionId));
  }

  onMessage(raw: string | Uint8Array | object): void {
    if (this.closed) return;
    let parsed: unknown;
    if (typeof raw === "object" && raw !== null && !(raw instanceof Uint8Array)) {
      parsed = raw;
    } else {
      const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
      try {
        parsed = JSON.parse(text);
      } catch {
        this.logger.debug({ raw: text.slice(0, 200) }, "rpc frame is not json");
        return;
      }
    }
    let frame;
    try {
      frame = parseRpcClientFrame(parsed);
    } catch (err) {
      this.logger.debug({ err }, "rpc frame rejected");
      return;
    }
    if (frame.type === "ping") {
      this.send({ type: "pong" });
      return;
    }
    if (frame.type === "close") {
      this.closed = true;
      this.onClose();
      return;
    }
    if (frame.type === "sub") {
      this.handleSub(frame.id, frame.scope, frame.since);
      return;
    }
    if (frame.type === "unsub") {
      this.handleUnsub(frame.id, frame.scope);
      return;
    }
    void this.dispatcher
      .dispatchCall(frame, (result) => this.send(result), this)
      .catch((err) => this.logger.error({ err }, "rpc dispatch failed"));
  }

  onClose(): void {
    for (const attachment of this.subscriptions.values()) {
      try {
        attachment.close();
      } catch (err) {
        this.logger.debug({ err }, "rpc attachment close failed");
      }
    }
    this.subscriptions.clear();
    for (const detach of this.busDetaches.values()) {
      try {
        detach();
      } catch (err) {
        this.logger.debug({ err }, "rpc bus detach failed");
      }
    }
    this.busDetaches.clear();
  }

  private handleSub(id: number, scope: string, since: number | undefined): void {
    const chat = parseChatScope(scope);
    if (chat) {
      this.handleChatSub(id, scope, chat, since);
      return;
    }
    const bus = parseBusScope(scope);
    if (bus) {
      this.handleBusSub(id, scope, bus);
      return;
    }
    this.send({
      type: "result",
      id,
      ok: false,
      error: { code: RpcErrorCode.ScopeNotSupported, message: `Scope not supported: ${scope}` },
    });
  }

  private handleBusSub(id: number, scope: string, bus: { projectId: string; channel: string }): void {
    let detach: () => void;
    try {
      detach = this.bus.attach(bus.projectId, bus.channel, (event) => {
        this.send({
          type: "event",
          scope,
          event: event.type,
          payload: event.payload,
          ts: Date.now(),
        });
      }).detach;
    } catch (err) {
      this.send({
        type: "result",
        id,
        ok: false,
        error: {
          code: toAppError(err).code,
          message: err instanceof Error ? err.message : "bus subscribe failed",
        },
      });
      return;
    }
    this.busDetaches.get(scope)?.();
    this.busDetaches.set(scope, detach);
    this.send({ type: "snapshot", id, events: [] });
  }

  private handleChatSub(
    id: number,
    scope: string,
    chat: { projectId: string; agentId: string; sessionId: string },
    since: number | undefined,
  ): void {
    let attachment: ChatAttachment;
    try {
      const project = this.resolveProject(chat.projectId);
      if (!project) {
        throw new RpcAppError(RpcErrorCode.AppNotFound, "Unknown project");
      }
      attachment = this.hub.attach(
        project.handle.sessions,
        chat.agentId,
        chat.sessionId,
        (ev) => this.send(toChatEventFrame(scope, ev)),
        since !== undefined ? { since } : undefined,
      );
    } catch (err) {
      this.send({
        type: "result",
        id,
        ok: false,
        error: {
          code: toAppError(err).code,
          message: err instanceof Error ? err.message : "subscribe failed",
          data: { errorCode: classifyRunError(err) },
        },
      });
      return;
    }
    const previous = this.subscriptions.get(scope);
    if (previous) {
      try {
        previous.close();
      } catch {
        /* already closed */
      }
    }
    this.subscriptions.set(scope, attachment);
    this.send({ type: "snapshot", id, events: [] });
    attachment.ready.catch((err) => {
      this.send(
        toChatEventFrame(scope, {
          type: "error",
          message: err instanceof Error ? err.message : "session attach failed",
          code: classifyRunError(err),
        }),
      );
    });
  }

  private handleUnsub(id: number, scope: string): void {
    const attachment = this.subscriptions.get(scope);
    if (attachment) {
      this.subscriptions.delete(scope);
      try {
        attachment.close();
      } catch (err) {
        this.logger.debug({ err }, "rpc attachment close failed");
      }
    }
    const detach = this.busDetaches.get(scope);
    if (detach) {
      this.busDetaches.delete(scope);
      try {
        detach();
      } catch (err) {
        this.logger.debug({ err }, "rpc bus detach failed");
      }
    }
    this.send({ type: "result", id, ok: true, data: { ok: true } });
  }

  private send(frame: RpcServerFrame): void {
    try {
      this.socket.send(JSON.stringify(frame));
    } catch {
      /* socket already closed */
    }
  }
}
