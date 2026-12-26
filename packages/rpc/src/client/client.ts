import {
  RpcErrorCode,
  type RpcEventFrame,
  type RpcServerFrame,
} from "@spherse/contracts";
import type { RpcCloseInfo, RpcTransport } from "./transport.js";

type PendingEntry = {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
};

export type RpcEventHandler = (event: RpcEventFrame) => void;

export class RpcCallError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

export interface SubscribeOptions {
  since?: number;
}

export class RpcClient {
  private nextId = 1;
  private readonly pendingCalls = new Map<number, PendingEntry>();
  private readonly pendingSubs = new Map<number, PendingEntry>();
  private readonly eventHandlers = new Map<string, Set<RpcEventHandler>>();
  private readonly activeSubs = new Map<string, SubscribeOptions>();
  private closed = false;
  private readonly reopenHandlers = new Set<() => void>();
  private readonly closedHandlers = new Set<(info?: RpcCloseInfo) => void>();
  private readonly frameHandler: (frame: RpcServerFrame) => void;
  private readonly closedHandler: (info?: RpcCloseInfo) => void;
  private readonly removeFrameListener: () => void;
  private readonly removeClosedListener: () => void;
  private readonly removeReopenListener: (() => void) | undefined;

  constructor(private readonly transport: RpcTransport) {
    this.frameHandler = (frame) => this.handleFrame(frame);
    this.closedHandler = (info) => {
      this.failPending(new Error(`rpc transport ${info?.reason ?? "closed"}`));
      for (const handler of this.closedHandlers) handler(info);
    };
    this.removeFrameListener = transport.onFrame(this.frameHandler);
    this.removeClosedListener = transport.onClosed(this.closedHandler);
    this.removeReopenListener = transport.onReopen?.(() => {
      for (const handler of this.reopenHandlers) handler();
    });
  }

  onReopen(handler: () => void): () => void {
    this.reopenHandlers.add(handler);
    return () => this.reopenHandlers.delete(handler);
  }

  onClosed(handler: (info?: RpcCloseInfo) => void): () => void {
    this.closedHandlers.add(handler);
    return () => this.closedHandlers.delete(handler);
  }

  getCloseInfo(): RpcCloseInfo | null {
    if (this.closed) return { reason: "closed" };
    return this.transport.getCloseInfo?.() ?? null;
  }

  connect(): Promise<void> {
    if (this.closed) return Promise.reject(new Error("rpc client disposed"));
    return this.transport.connect();
  }

  reconnect(): Promise<void> {
    if (this.closed) return Promise.reject(new Error("rpc client disposed"));
    this.failPending(new Error("rpc transport reconnecting"));
    return this.transport.reconnect ? this.transport.reconnect() : this.transport.connect();
  }

  probe(): void {
    this.transport.probe?.();
  }

  call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    if (this.closed) return Promise.reject(new Error("rpc client disposed"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      void this.withReady(() => {
        this.pendingCalls.set(id, {
          resolve: (value) => resolve(value as T),
          reject,
        });
        try {
          const sent = this.transport.send({
            type: "call",
            id,
            method,
            ...(params !== undefined ? { params } : {}),
          });
          if (sent === false) {
            this.pendingCalls.delete(id);
            throw new Error("rpc transport not ready");
          }
        } catch (err) {
          this.pendingCalls.delete(id);
          throw err;
        }
      }).catch((err: unknown) => {
        this.pendingCalls.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  onEvent(scope: string, handler: RpcEventHandler): () => void {
    let set = this.eventHandlers.get(scope);
    if (!set) {
      set = new Set();
      this.eventHandlers.set(scope, set);
    }
    set.add(handler);
    return () => {
      set.delete(handler);
      if (set.size === 0) this.eventHandlers.delete(scope);
    };
  }

  subscribe(scope: string, options: SubscribeOptions = {}): Promise<void> {
    if (this.closed) return Promise.reject(new Error("rpc client disposed"));
    const id = this.nextId++;
    this.activeSubs.set(scope, options);
    return new Promise<void>((resolve, reject) => {
      void this.withReady(() => {
        this.pendingSubs.set(id, { resolve: () => resolve(), reject });
        try {
          const sent = this.transport.send({
            type: "sub",
            id,
            scope,
            ...(options.since !== undefined ? { since: options.since } : {}),
          });
          if (sent === false) {
            this.pendingSubs.delete(id);
            throw new Error("rpc transport not ready");
          }
        } catch (err) {
          this.pendingSubs.delete(id);
          throw err;
        }
      }).catch((err: unknown) => {
        this.pendingSubs.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  unsubscribe(scope: string): void {
    if (this.closed || !this.activeSubs.has(scope)) return;
    this.activeSubs.delete(scope);
    const id = this.nextId++;
    void this.withReady(() => {
      this.transport.send({ type: "unsub", id, scope });
    }).catch(() => {});
  }

  async resubscribeAll(): Promise<void> {
    await this.withReady(() => {});
    await Promise.all(
      [...this.activeSubs.entries()].map(([scope, options]) => {
        const id = this.nextId++;
        return new Promise<void>((resolve, reject) => {
          this.pendingSubs.set(id, { resolve: () => resolve(), reject });
          try {
            const sent = this.transport.send({
              type: "sub",
              id,
              scope,
              ...(options.since !== undefined ? { since: options.since } : {}),
            });
            if (sent === false) {
              this.pendingSubs.delete(id);
              reject(new Error("rpc transport not ready"));
            }
          } catch (err) {
            this.pendingSubs.delete(id);
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        });
      }),
    );
  }

  private withReady(send: () => void): Promise<void> {
    return this.transport.connect().then(() => {
      if (this.closed) throw new Error("rpc client disposed");
      send();
    });
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.removeFrameListener();
    this.removeClosedListener();
    this.removeReopenListener?.();
    this.failPending(new Error("rpc client disposed"));
    this.eventHandlers.clear();
    this.activeSubs.clear();
    this.closedHandlers.clear();
    this.reopenHandlers.clear();
    this.transport.close();
  }

  private handleFrame(frame: RpcServerFrame): void {
    if (frame.type === "event") {
      this.dispatchEvent(frame);
      return;
    }
    if (frame.type === "snapshot") {
      for (const event of frame.events) this.dispatchEvent(event);
      this.pendingSubs.get(frame.id)?.resolve(undefined);
      this.pendingSubs.delete(frame.id);
      return;
    }
    if (frame.type === "result") {
      const sub = this.pendingSubs.get(frame.id);
      if (sub) {
        this.pendingSubs.delete(frame.id);
        if (!frame.ok) {
          const error = frame.error;
          sub.reject(
            new RpcCallError(
              error?.message ?? "subscription failed",
              error?.code ?? RpcErrorCode.InternalError,
              error?.data,
            ),
          );
        } else {
          sub.resolve(undefined);
        }
        return;
      }
      const call = this.pendingCalls.get(frame.id);
      if (!call) return;
      this.pendingCalls.delete(frame.id);
      if (frame.ok) {
        call.resolve(frame.data);
      } else {
        const error = frame.error;
        call.reject(
          new RpcCallError(
            error?.message ?? "rpc call failed",
            error?.code ?? RpcErrorCode.InternalError,
            error?.data,
          ),
        );
      }
      return;
    }
  }

  private dispatchEvent(event: RpcEventFrame): void {
    const set = this.eventHandlers.get(event.scope);
    if (!set) return;
    for (const handler of set) handler(event);
  }

  private failPending(error: Error): void {
    for (const [id, entry] of this.pendingCalls) {
      this.pendingCalls.delete(id);
      entry.reject(error);
    }
    for (const [id, entry] of this.pendingSubs) {
      this.pendingSubs.delete(id);
      entry.reject(error);
    }
  }
}
