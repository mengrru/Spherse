import {
  ConflictError,
  type Attachment,
  type SessionEvent,
  type SessionsService,
} from "@spherse/core";
import type { RpcLogger } from "../host/index.js";
import { ChannelClosedError } from "./chat-errors.js";
import { classifyRunError } from "./classify-run-error.js";
import { detectOpenTurn, replayHandshake } from "./chat-replay.js";
import { EphemeralEventProjector, RunSnapshot } from "./chat-run-snapshot.js";

type CoreEventHandler = Parameters<SessionsService["sendMessage"]>[3];
type Subscriber = (event: unknown) => void;

type ChannelState = "opening" | "open" | "closed";
export type ChannelCloseReason = "idle" | "runtime-closed" | "server-closed" | "restore-failed";

export type ControlRequestDecision =
  | { approved: boolean; reason?: string }
  | { answer?: string; timedOut: boolean };

export interface ChatSessionAttachment {
  ready: Promise<void>;
  sendMessage(content: string, attachments?: Attachment[], clientId?: string): Promise<void>;
  retryLastTurn(): Promise<void>;
  withdrawLastTurn(): Promise<void>;
  abort(): void;
  resolveControlRequest(
    requestId: string,
    decision: ControlRequestDecision,
  ): Promise<void>;
  close(): void;
}

export class ChatChannel {
  private state: ChannelState = "opening";
  private readyPromise?: Promise<void>;
  private leases = 0;
  private readonly subscribers = new Set<Subscriber>();
  private running = false;
  private openTurn = false;
  private ownTurnOpened = false;
  private pendingClientId?: string;
  private readonly snapshot = new RunSnapshot();
  private readonly ephemeral = new EphemeralEventProjector();
  private logUnsubscribe?: () => void;

  private constructor(
    private readonly runtime: SessionsService,
    private readonly logger: RpcLogger,
    readonly agentId: string,
    readonly sessionId: string,
    private readonly dispose: () => void,
  ) {}

  static open(
    runtime: SessionsService,
    logger: RpcLogger,
    agentId: string,
    sessionId: string,
    dispose: () => void,
  ): ChatChannel {
    return new ChatChannel(runtime, logger, agentId, sessionId, dispose);
  }

  attach(subscriber: Subscriber, since?: number): ChatSessionAttachment {
    if (this.state === "closed") {
      throw new ChannelClosedError(`Chat channel for session "${this.sessionId}" is closed`);
    }
    this.leases += 1;
    let active = true;
    let subscribed = false;

    const ready = this.ensureReady().then(
      () => {
        if (!active) return;
        if (this.state !== "open") {
          throw new ChannelClosedError(`Chat channel for session "${this.sessionId}" is closed`);
        }
        this.handshake(subscriber, since);
        this.subscribers.add(subscriber);
        subscribed = true;
      },
      (err) => {
        if (!active) return;
        throw err;
      },
    );
    void ready.catch(() => {});

    const ensureUsable = async (): Promise<boolean> => {
      await ready;
      if (!active) return false;
      if (this.state !== "open") {
        throw new ChannelClosedError(`Chat channel for session "${this.sessionId}" is closed`);
      }
      return true;
    };

    return {
      ready,
      sendMessage: async (content, attachments, clientId) => {
        if (!(await ensureUsable())) return;
        try {
          await this.startRun((onEvent) => {
            if (clientId !== undefined) this.pendingClientId = clientId;
            return this.runtime.sendMessage(
              this.sessionId,
              content,
              attachments ?? [],
              onEvent,
            );
          });
        } catch (err) {
          if (clientId !== undefined && this.pendingClientId === clientId) {
            this.pendingClientId = undefined;
          }
          throw err;
        }
      },
      retryLastTurn: async () => {
        if (!(await ensureUsable())) return;
        await this.startRun((onEvent) =>
          this.runtime.retryLastTurn(this.sessionId, onEvent),
        );
      },
      withdrawLastTurn: async () => {
        if (!(await ensureUsable())) return;
        if (this.running || this.openTurn) {
          throw new ConflictError(`Session "${this.sessionId}" is already running`);
        }
        await this.runtime.withdrawLastTurn(this.sessionId);
      },
      abort: () => {
        if (active && this.state !== "closed") this.runtime.abortSession(this.sessionId);
      },
      resolveControlRequest: async (requestId, decision) => {
        if (active && this.state !== "closed") {
          await this.runtime.resolveControlRequest(this.sessionId, requestId, decision);
        }
      },
      close: () => {
        if (!active) return;
        active = false;
        this.leases = Math.max(0, this.leases - 1);
        if (subscribed) this.subscribers.delete(subscriber);
        this.cleanupIfIdle();
      },
    };
  }

  async startDetachedRun(content: string): Promise<void> {
    if (this.state === "closed") {
      throw new ChannelClosedError(`Chat channel for session "${this.sessionId}" is closed`);
    }
    this.leases += 1;
    try {
      await this.ensureReady();
      if (this.state !== "open") {
        throw new ChannelClosedError(`Chat channel for session "${this.sessionId}" is closed`);
      }
      if (this.running || this.openTurn) {
        throw new ConflictError(`Session "${this.sessionId}" is already running`);
      }
    } catch (err) {
      this.leases -= 1;
      this.cleanupIfIdle();
      throw err;
    }
    this.startRun((onEvent) =>
      this.runtime.sendMessage(this.sessionId, content, [], onEvent),
    )
      .catch((err) => {
        this.logger.error({ err, sessionId: this.sessionId }, "detached chat run failed");
        this.publish({
          type: "error",
          message: err instanceof Error ? err.message : "chat error",
          code: classifyRunError(err),
        });
      })
      .finally(() => {
        this.leases -= 1;
        this.cleanupIfIdle();
      });
  }

  close(reason: ChannelCloseReason): void {
    if (this.state === "closed") return;
    this.state = "closed";
    this.releaseSubscription();
    this.subscribers.clear();
    this.snapshot.reset();
    this.ephemeral.reset();
    this.dispose();
    this.logger.info(
      {
        sessionId: this.sessionId,
        reason,
        leases: this.leases,
        running: this.running,
        runActive: this.openTurn,
      },
      "chat channel closed",
    );
  }

  private cleanupIfIdle(): void {
    if (
      this.state !== "open" ||
      this.leases > 0 ||
      this.running ||
      this.openTurn
    ) {
      return;
    }
    const released = this.runtime.releaseSession(this.sessionId);
    this.logger.debug({ sessionId: this.sessionId, released }, "chat channel released session");
    this.close("idle");
  }

  private ensureReady(): Promise<void> {
    if (this.state === "closed") {
      return Promise.reject(
        new ChannelClosedError(`Chat channel for session "${this.sessionId}" is closed`),
      );
    }
    this.readyPromise ??= this.start();
    return this.readyPromise;
  }

  private async start(): Promise<void> {
    try {
      await this.runtime.restoreSession(this.agentId, this.sessionId);
    } catch (err) {
      this.close("restore-failed");
      this.logger.warn({ err, sessionId: this.sessionId }, "chat channel restore failed");
      throw err;
    }
    if (this.state === "closed") return;
    this.state = "open";
    if (!this.subscribeLog()) {
      this.close("runtime-closed");
      throw new ChannelClosedError(`Chat channel for session "${this.sessionId}" is closed`);
    }
    this.logger.debug(
      { sessionId: this.sessionId, leases: this.leases, running: this.running },
      "chat channel opened",
    );
    this.cleanupIfIdle();
  }

  private releaseSubscription(): void {
    this.logUnsubscribe?.();
    this.logUnsubscribe = undefined;
  }

  private subscribeLog(): boolean {
    const openTurn = detectOpenTurn(this.runtime, this.sessionId);
    if (openTurn === null) return false;
    this.openTurn = openTurn;
    const unsub = this.runtime.subscribeSessionEvents(this.sessionId, (event) => {
      if (this.state !== "open") return;
      this.handleLogEvent(event);
    });
    if (!unsub) return false;
    this.logUnsubscribe = unsub;
    return true;
  }

  private handleLogEvent(event: SessionEvent): void {
    switch (event.type) {
      case "turn/start":
        this.openTurn = true;
        if (this.running) {
          this.ownTurnOpened = true;
        }
        break;
      case "turn/end":
        this.openTurn = false;
        this.ownTurnOpened = false;
        this.ephemeral.reset();
        this.snapshot.reset();
        break;
      case "assistant/message":
        this.ephemeral.clearStream();
        this.snapshot.clearAssistantStream();
        break;
      case "tool/result": {
        const toolCallId = (event.data.message as { toolCallId?: unknown } | undefined)?.toolCallId;
        if (typeof toolCallId === "string") {
          this.snapshot.clearTool(toolCallId);
        }
        break;
      }
      default:
        break;
    }

    if (event.type === "user/message" && event.data.source !== "triggered") {
      const clientId = this.pendingClientId;
      this.pendingClientId = undefined;
      this.publish({
        type: "session_event",
        event,
        ...(clientId !== undefined ? { clientId } : {}),
      });
    } else {
      this.publish({ type: "session_event", event });
    }

    if (event.type === "turn/end") {
      this.cleanupIfIdle();
    }
  }

  private handshake(subscriber: Subscriber, since: number | undefined): void {
    if (this.state !== "open") return;
    const ok = replayHandshake({
      source: this.runtime,
      sessionId: this.sessionId,
      since,
      snapshot: this.snapshot.inFlight,
      runActive: this.openTurn,
      notify: (event) => this.notify(subscriber, event),
    });
    if (!ok) {
      this.close("runtime-closed");
      throw new ChannelClosedError(`Chat channel for session "${this.sessionId}" is closed`);
    }
  }

  private async startRun(
    executor: (onEvent: CoreEventHandler) => Promise<void>,
  ): Promise<void> {
    if (this.running || this.openTurn) {
      throw new ConflictError(`Session "${this.sessionId}" is already running`);
    }
    this.running = true;
    this.ownTurnOpened = false;
    this.snapshot.reset();
    this.ephemeral.reset();
    try {
      await executor((event) => {
        if (this.state !== "open") return;
        const frame = this.ephemeral.project(event);
        if (frame !== undefined) {
          this.snapshot.record(frame);
          this.publish(frame);
        }
      });
    } finally {
      this.running = false;
      this.snapshot.reset();
      this.ephemeral.reset();
      this.pendingClientId = undefined;
      if (this.ownTurnOpened) {
        this.ownTurnOpened = false;
        if (this.openTurn) {
          this.openTurn = false;
        }
      }
      if (this.state === "open" && this.runtime.getActiveSessionEvents(this.sessionId) === null) {
        this.close("runtime-closed");
      } else {
        this.cleanupIfIdle();
      }
    }
  }

  private publish(event: unknown): void {
    if (this.state !== "open") return;
    for (const subscriber of this.subscribers) {
      this.notify(subscriber, event);
    }
  }

  private notify(subscriber: Subscriber, event: unknown): void {
    try {
      subscriber(event);
    } catch (err) {
      this.logger.debug(
        { err, sessionId: this.sessionId },
        "chat session subscriber failed",
      );
    }
  }
}
