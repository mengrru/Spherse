import { parseRpcServerFrame, type RpcClientFrame, type RpcServerFrame } from "@spherse/contracts";
import type { RpcTransport } from "@spherse/rpc";

const READY_SIGNAL = "spherse-worker-ready";
const ERROR_SIGNAL = "spherse-worker-error";
const SHUTDOWN_SIGNAL = "spherse-worker-shutdown";
const SHUTDOWN_ACK_SIGNAL = "spherse-worker-shutdown-ack";
const BOOT_TIMEOUT_MS = 30_000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 3_000;

interface WorkerEndpoint {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (ev: MessageEvent) => void): void;
  removeEventListener?(type: "message", listener: (ev: MessageEvent) => void): void;
  onError(listener: (message: string) => void): void;
  dispose(): void;
}

function createWorkerEndpoint(): WorkerEndpoint {
  if (typeof Worker === "function") {
    const worker = new Worker(new URL("../worker/index.ts", import.meta.url), {
      type: "module",
      name: "spherse-runtime",
    });
    return {
      postMessage: (message) => worker.postMessage(message),
      addEventListener: (type, listener) => worker.addEventListener(type, listener),
      removeEventListener: (type, listener) => worker.removeEventListener?.(type, listener),
      onError: (listener) => {
        worker.onerror = (err) => listener(err?.message || "unknown");
      },
      dispose: () => {
        worker.terminate?.();
      },
    };
  }
  throw new Error("Web Workers are not supported in this browser");
}

export class RuntimeWorker {
  private endpoint: WorkerEndpoint | null = null;
  private readyPromise: Promise<void> | null = null;
  private rejectPendingBoot: ((err: Error) => void) | null = null;
  private bootTimer: ReturnType<typeof setTimeout> | null = null;
  private pagehideRegistered = false;
  private shutDown = false;
  private shutdownPromise: Promise<void> | null = null;
  private readonly frameListeners = new Set<(frame: RpcServerFrame) => void>();
  private readonly closedListeners = new Set<() => void>();
  private readonly handlePagehide = (event: PageTransitionEvent) => {
    if (event.persisted) return;
    this.dispose();
  };

  private clearBootTimer(): void {
    if (this.bootTimer !== null) {
      clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }
  }

  private registerPagehide(): void {
    if (this.pagehideRegistered || typeof globalThis.addEventListener !== "function") return;
    this.pagehideRegistered = true;
    globalThis.addEventListener("pagehide", this.handlePagehide);
  }

  dispose(): void {
    if (this.pagehideRegistered && typeof globalThis.removeEventListener === "function") {
      globalThis.removeEventListener("pagehide", this.handlePagehide);
      this.pagehideRegistered = false;
    }
    if (this.endpoint) {
      this.resetEndpoint(this.endpoint, false, new Error("spherse runtime worker disposed"));
    } else {
      this.clearBootTimer();
    }
  }

  shutdown(timeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.shutDown = true;
    this.shutdownPromise = (async () => {
      const target = this.endpoint;
      if (!target) {
        this.dispose();
        return;
      }
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          target.removeEventListener?.("message", onMessage);
          resolve();
        };
        const onMessage = (ev: MessageEvent) => {
          const data = ev.data as { type?: unknown } | undefined;
          if (data?.type === SHUTDOWN_ACK_SIGNAL) {
            finish();
          }
        };
        const timer = setTimeout(finish, timeoutMs);
        target.addEventListener("message", onMessage);
        try {
          target.postMessage({ type: SHUTDOWN_SIGNAL });
        } catch {
          finish();
        }
      });
      this.dispose();
      for (const listener of [...this.closedListeners]) listener();
    })();
    return this.shutdownPromise;
  }

  private resetEndpoint(target: WorkerEndpoint, notifyClosed: boolean, bootRejectError?: Error): void {
    if (this.endpoint !== target) return;
    this.clearBootTimer();
    const rejectBoot = this.rejectPendingBoot;
    this.rejectPendingBoot = null;
    this.endpoint = null;
    this.readyPromise = null;
    try {
      target.dispose();
    } catch {
      void 0;
    }
    if (bootRejectError && rejectBoot) {
      rejectBoot(bootRejectError);
    }
    if (notifyClosed) {
      for (const listener of [...this.closedListeners]) listener();
    }
  }

  acquire(): { ready: Promise<void>; send: (message: RpcClientFrame) => void } {
    if (this.shutDown) {
      return {
        ready: Promise.reject(new Error("spherse runtime worker shut down")),
        send: () => {},
      };
    }
    if (!this.endpoint) {
      let endpoint: WorkerEndpoint;
      try {
        endpoint = createWorkerEndpoint();
      } catch (err) {
        return {
          ready: Promise.reject(err instanceof Error ? err : new Error(String(err))),
          send: () => {},
        };
      }
      this.endpoint = endpoint;
      this.registerPagehide();

      let settled = false;
      this.readyPromise = new Promise<void>((resolve, reject) => {
        this.rejectPendingBoot = (err: Error) => {
          if (settled) return;
          settled = true;
          reject(err);
        };
        const failBoot = (message: string) => {
          if (this.endpoint !== endpoint) return;
          if (settled) {
            this.resetEndpoint(endpoint, true);
            return;
          }
          settled = true;
          this.rejectPendingBoot = null;
          this.resetEndpoint(endpoint, false);
          reject(new Error(message));
        };

        this.bootTimer = setTimeout(() => {
          failBoot("spherse runtime worker boot timeout");
        }, BOOT_TIMEOUT_MS);

        endpoint.addEventListener("message", (ev: MessageEvent) => {
          if (this.endpoint !== endpoint) return;
          const data = ev.data as { type?: unknown; message?: unknown } | undefined;
          if (data?.type === READY_SIGNAL) {
            if (settled) return;
            settled = true;
            this.rejectPendingBoot = null;
            this.clearBootTimer();
            resolve();
            return;
          }
          if (data?.type === ERROR_SIGNAL) {
            const detail = typeof data.message === "string" && data.message ? data.message : "unknown";
            failBoot(`spherse runtime worker init failed: ${detail}`);
          }
        });

        endpoint.onError((message) => {
          failBoot(`spherse runtime worker failed: ${message}`);
        });
      });

      endpoint.addEventListener("message", (ev: MessageEvent) => {
        if (this.endpoint !== endpoint) return;
        const parsed = typeof ev.data === "string" ? safeJsonParse(ev.data) : ev.data;
        if (!parsed || typeof parsed !== "object") return;
        const signal = (parsed as { type?: unknown }).type;
        if (
          signal === READY_SIGNAL ||
          signal === ERROR_SIGNAL ||
          signal === SHUTDOWN_SIGNAL ||
          signal === SHUTDOWN_ACK_SIGNAL
        ) {
          return;
        }
        let frame: RpcServerFrame;
        try {
          frame = parseRpcServerFrame(parsed);
        } catch {
          return;
        }
        for (const listener of [...this.frameListeners]) listener(frame);
      });
    }
    return {
      ready: this.readyPromise!,
      send: (message) => this.endpoint?.postMessage(message),
    };
  }

  send(message: RpcClientFrame): void {
    if (this.shutDown) return;
    const handle = this.acquire();
    handle.ready.catch(() => {});
    handle.send(message);
  }

  onFrame(listener: (frame: RpcServerFrame) => void): () => void {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  onClosed(listener: () => void): () => void {
    this.closedListeners.add(listener);
    return () => this.closedListeners.delete(listener);
  }
}

const runtimeWorker = new RuntimeWorker();

export function shutdownDefaultRuntimeWorker(timeoutMs?: number): Promise<void> {
  return runtimeWorker.shutdown(timeoutMs);
}

export function disposeDefaultRuntimeWorker(): void {
  runtimeWorker.dispose();
}

export class RpcWorkerTransport implements RpcTransport {
  constructor(private readonly runtime: RuntimeWorker = runtimeWorker) {}

  connect(): Promise<void> {
    return this.runtime.acquire().ready;
  }

  send(frame: RpcClientFrame): void {
    this.runtime.send(frame);
  }

  onFrame(handler: (frame: RpcServerFrame) => void): () => void {
    return this.runtime.onFrame(handler);
  }

  onClosed(handler: () => void): () => void {
    return this.runtime.onClosed(handler);
  }

  close(): void {}
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
