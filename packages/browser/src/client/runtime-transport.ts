import { parseRpcServerFrame, type RpcClientFrame, type RpcServerFrame } from "@spherse/contracts";
import type { RpcTransport } from "@spherse/rpc";

const READY_SIGNAL = "spherse-worker-ready";
const ERROR_SIGNAL = "spherse-worker-error";
const BOOT_TIMEOUT_MS = 30_000;

interface WorkerEndpoint {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (ev: MessageEvent) => void): void;
  onError(listener: (message: string) => void): void;
  dispose(): void;
}

function createWorkerEndpoint(): WorkerEndpoint {
  if (typeof SharedWorker === "function") {
    try {
      const worker = new SharedWorker(new URL("../worker/index.ts", import.meta.url), {
        type: "module",
        name: "spherse-runtime",
      });
      worker.port.start();
      return {
        postMessage: (message) => worker.port.postMessage(message),
        addEventListener: (type, listener) => worker.port.addEventListener(type, listener),
        onError: (listener) => {
          worker.onerror = (err) => listener(err?.message || "unknown");
        },
        dispose: () => {
          worker.port.close?.();
        },
      };
    } catch {
      void 0;
    }
  }
  if (typeof Worker === "function") {
    const worker = new Worker(new URL("../worker/index.ts", import.meta.url), {
      type: "module",
      name: "spherse-runtime",
    });
    return {
      postMessage: (message) => worker.postMessage(message),
      addEventListener: (type, listener) => worker.addEventListener(type, listener),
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
  private bootTimer: ReturnType<typeof setTimeout> | null = null;
  private pagehideRegistered = false;
  private readonly frameListeners = new Set<(frame: RpcServerFrame) => void>();
  private readonly closedListeners = new Set<() => void>();
  private readonly handlePagehide = (event: PageTransitionEvent) => {
    if (event.persisted) return;
    this.endpoint?.postMessage({ type: "close" });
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
      this.resetEndpoint(this.endpoint, false);
    } else {
      this.clearBootTimer();
    }
  }

  private resetEndpoint(target: WorkerEndpoint, notifyClosed: boolean): void {
    if (this.endpoint !== target) return;
    this.clearBootTimer();
    this.endpoint = null;
    this.readyPromise = null;
    try {
      target.dispose();
    } catch {
      void 0;
    }
    if (notifyClosed) {
      for (const listener of [...this.closedListeners]) listener();
    }
  }

  acquire(): { ready: Promise<void>; send: (message: RpcClientFrame) => void } {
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
        const failBoot = (message: string) => {
          if (this.endpoint !== endpoint) return;
          if (settled) {
            this.resetEndpoint(endpoint, true);
            return;
          }
          settled = true;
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
        if (signal === READY_SIGNAL || signal === ERROR_SIGNAL) return;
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

export class RpcSharedWorkerTransport implements RpcTransport {
  constructor(private readonly runtime: RuntimeWorker = runtimeWorker) {}

  connect(): Promise<void> {
    return this.runtime.acquire().ready;
  }

  send(frame: RpcClientFrame): void {
    this.runtime.acquire().send(frame);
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
