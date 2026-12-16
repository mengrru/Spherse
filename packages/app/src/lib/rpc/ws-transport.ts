import { isRpcPongFrame, parseRpcServerFrame, type RpcClientFrame, type RpcServerFrame } from "@spherse/contracts";
import { buildWsUrl } from "../api.js";
import { WsConnection } from "../ws/ws-connection.js";
import type { RpcCloseInfo, RpcCloseReason, RpcTransport } from "@spherse/rpc";

export const RPC_WS_MAX_RETRIES = 10;
export const RPC_WS_FATAL_CLOSE_CODES: ReadonlySet<number> = new Set([1008, 4001, 4401, 4403]);

export interface RpcWsTransportOptions {
  baseUrl: () => string | Promise<string>;
  accessToken?: () => string | Promise<string | null | undefined> | null;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  maxRetries?: number;
  fatalCloseCodes?: ReadonlySet<number>;
}

export class RpcWsTransport implements RpcTransport {
  private readonly connection: WsConnection;
  private readonly frameHandlers = new Set<(frame: RpcServerFrame) => void>();
  private readonly closedHandlers = new Set<(info?: RpcCloseInfo) => void>();
  private readonly reopenHandlers = new Set<() => void>();
  private readonly openWaiters = new Set<{
    resolve: () => void;
    reject: (err: Error) => void;
  }>();
  private lastNotifiedCloseReason: RpcCloseReason | null = null;
  private wasOpen = false;
  private everOpenedOrClosed = false;
  private connecting = false;
  private reconnecting = false;
  private attemptGen = 0;
  private closeInfo: RpcCloseInfo | null = null;

  constructor(options: RpcWsTransportOptions) {
    this.connection = new WsConnection(
      {
        url: async () => {
          const baseUrl = await options.baseUrl();
          if (!baseUrl) return "";
          const token = options.accessToken ? await options.accessToken() : null;
          return buildWsUrl(baseUrl, "/ws/rpc", token ?? null);
        },
        heartbeat: {
          pingIntervalMs: options.pingIntervalMs ?? 30000,
          pongTimeoutMs: options.pongTimeoutMs ?? 60000,
        },
        backoffMs: [1000, 2000, 5000, 10000, 30000],
        maxRetries: options.maxRetries ?? RPC_WS_MAX_RETRIES,
        fatalCloseCodes: options.fatalCloseCodes ?? RPC_WS_FATAL_CLOSE_CODES,
        probeTimeoutMs: 5000,
        pingPayload: JSON.stringify({ type: "ping" }),
        isPong: isRpcPongFrame,
        label: "rpc-ws",
      },
      {
        onMessage: (parsed) => {
          let frame: RpcServerFrame;
          try {
            frame = parseRpcServerFrame(parsed);
          } catch {
            return;
          }
          for (const handler of this.frameHandlers) handler(frame);
        },
        onStateChange: ({ state, closeCode }) => {
          if (state === "connecting") {
            this.connecting = false;
            this.reconnecting = false;
            return;
          }
          if (state === "open") {
            this.connecting = false;
            this.reconnecting = false;
            this.wasOpen = true;
            this.closeInfo = null;
            const shouldReopen = this.everOpenedOrClosed;
            this.everOpenedOrClosed = true;
            this.lastNotifiedCloseReason = null;
            if (shouldReopen) {
              for (const handler of this.reopenHandlers) handler();
            }
            for (const waiter of this.openWaiters) waiter.resolve();
            this.openWaiters.clear();
            return;
          }
          if (state === "waiting-backoff") {
            this.connecting = false;
            this.reconnecting = false;
            if (!this.wasOpen) return;
            this.wasOpen = false;
            const info: RpcCloseInfo = { reason: "closed" };
            this.closeInfo = info;
            this.everOpenedOrClosed = true;
            if (this.lastNotifiedCloseReason === "closed") return;
            this.lastNotifiedCloseReason = "closed";
            for (const handler of this.closedHandlers) handler(info);
            return;
          }
          if (state === "closed" || state === "failed" || state === "fatal") {
            this.connecting = false;
            this.reconnecting = false;
            this.wasOpen = false;
            const info: RpcCloseInfo = {
              reason: state,
              ...(closeCode !== undefined ? { closeCode } : {}),
            };
            this.closeInfo = info;
            const error = new Error(`rpc transport ${state}`);
            this.rejectOpenWaiters(error);
            this.everOpenedOrClosed = true;
            if (this.lastNotifiedCloseReason === state) return;
            this.lastNotifiedCloseReason = state;
            for (const handler of this.closedHandlers) handler(info);
          }
        },
      },
    );
  }

  getCloseInfo(): RpcCloseInfo | null {
    return this.closeInfo;
  }

  isWaitingBackoffOrFailed(): boolean {
    if (this.reconnecting) return false;
    const state = this.connection.getState();
    return state === "waiting-backoff" || state === "failed";
  }

  connect(): Promise<void> {
    if (this.reconnecting || this.connecting) {
      return this.waitForOpen();
    }
    const state = this.connection.getState();
    if (state === "open") return Promise.resolve();
    if (state === "failed" || state === "fatal") {
      return Promise.reject(new Error(`rpc transport ${state}`));
    }
    if (state === "waiting-backoff") {
      return this.waitForOpen();
    }
    if (state === "closed") {
      this.lastNotifiedCloseReason = null;
      this.closeInfo = null;
    }
    this.connecting = true;
    const gen = ++this.attemptGen;
    const pending = this.waitForOpen();
    void this.connection
      .connect()
      .catch(() => {})
      .finally(() => {
        if (gen !== this.attemptGen) return;
        this.connecting = false;
        const current = this.connection.getState();
        if (current !== "open" && current !== "connecting" && current !== "waiting-backoff") {
          this.rejectOpenWaiters(new Error(`rpc transport ${current}`));
        }
      });
    return pending;
  }

  reconnect(): Promise<void> {
    this.connecting = false;
    this.reconnecting = true;
    const wasActive = this.wasOpen;
    this.wasOpen = false;
    if (wasActive) {
      const info: RpcCloseInfo = { reason: "closed" };
      this.closeInfo = info;
      this.everOpenedOrClosed = true;
      this.lastNotifiedCloseReason = "closed";
      for (const handler of this.closedHandlers) handler(info);
    } else {
      this.lastNotifiedCloseReason = null;
      this.closeInfo = null;
    }
    const gen = ++this.attemptGen;
    const pending = this.waitForOpen();
    void this.connection
      .reconnect()
      .catch(() => {})
      .finally(() => {
        if (gen !== this.attemptGen) return;
        this.reconnecting = false;
        const current = this.connection.getState();
        if (current !== "open" && current !== "connecting" && current !== "waiting-backoff") {
          this.rejectOpenWaiters(new Error(`rpc transport ${current}`));
        }
      });
    return pending;
  }

  probe(): void {
    if (this.reconnecting) return;
    const state = this.connection.getState();
    if (state === "open") {
      this.connection.probe();
      return;
    }
    if (state === "failed") {
      void this.reconnect().catch(() => {});
    }
  }

  send(frame: RpcClientFrame): boolean {
    return this.connection.send(JSON.stringify(frame));
  }

  onFrame(handler: (frame: RpcServerFrame) => void): () => void {
    this.frameHandlers.add(handler);
    return () => this.frameHandlers.delete(handler);
  }

  onClosed(handler: (info?: RpcCloseInfo) => void): () => void {
    this.closedHandlers.add(handler);
    return () => this.closedHandlers.delete(handler);
  }

  onReopen(handler: () => void): () => void {
    this.reopenHandlers.add(handler);
    return () => this.reopenHandlers.delete(handler);
  }

  close(): void {
    this.attemptGen += 1;
    this.connecting = false;
    this.reconnecting = false;
    this.connection.close();
  }

  private waitForOpen(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.openWaiters.add({ resolve, reject });
    });
  }

  private rejectOpenWaiters(error: Error): void {
    for (const waiter of this.openWaiters) waiter.reject(error);
    this.openWaiters.clear();
  }
}
