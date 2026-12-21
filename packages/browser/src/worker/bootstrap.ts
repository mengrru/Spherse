import "./polyfills.js";
import { BrowserRpcApp, type RpcMessagePort } from "./rpc-app.js";
import {
  acquireWorkerRuntimeLock,
  type AcquireWorkerRuntimeLockOptions,
  type WorkerRuntimeLock,
} from "./worker-lock.js";

const ERROR_SIGNAL = "spherse-worker-error";
const SHUTDOWN_SIGNAL = "spherse-worker-shutdown";
const SHUTDOWN_ACK_SIGNAL = "spherse-worker-shutdown-ack";
const PING_SIGNAL = "spherse-worker-ping";
const PONG_SIGNAL = "spherse-worker-pong";

export const WORKER_BOOTED_SYMBOL = Symbol.for("spherse.browser.worker.booted");

export interface WorkerAppLike {
  attachPort(port: RpcMessagePort): void;
  dispose(): Promise<void>;
}

export interface WorkerScopeLike extends RpcMessagePort {
  addEventListener(type: "message", listener: (ev: MessageEvent) => void): void;
  close(): void;
}

export interface StartBrowserWorkerOptions {
  readonly guardTarget?: Record<symbol, unknown>;
  readonly scope?: WorkerScopeLike;
  readonly acquireLock?: (options?: AcquireWorkerRuntimeLockOptions) => Promise<WorkerRuntimeLock>;
  readonly createApp?: () => Promise<WorkerAppLike>;
}

export function startBrowserWorker(options: StartBrowserWorkerOptions = {}): boolean {
  const guardTarget = options.guardTarget ?? (globalThis as unknown as Record<symbol, unknown>);
  if (guardTarget[WORKER_BOOTED_SYMBOL]) {
    return false;
  }
  guardTarget[WORKER_BOOTED_SYMBOL] = true;

  const workerScope = options.scope ?? (self as unknown as WorkerScopeLike);
  const acquireLock = options.acquireLock ?? acquireWorkerRuntimeLock;
  const createApp = options.createApp ?? (() => BrowserRpcApp.create());

  let appPromise: Promise<WorkerAppLike | null> | null = null;
  let workerLock: WorkerRuntimeLock | null = null;
  let shuttingDown = false;
  let shutdownPromise: Promise<void> | null = null;
  const shutdownAbortController = new AbortController();

  function releaseWorkerLock(): void {
    const lock = workerLock;
    workerLock = null;
    lock?.release();
  }

  function handleShutdown(): Promise<void> {
    if (shutdownPromise) return shutdownPromise;
    shuttingDown = true;
    shutdownAbortController.abort();
    shutdownPromise = (async () => {
      try {
        const current = appPromise;
        if (current) {
          const app = await current.catch(() => null);
          if (app) {
            await app.dispose();
          }
        }
      } catch (err) {
        console.error({ err }, "browser rpc app shutdown failed");
      } finally {
        releaseWorkerLock();
        try {
          workerScope.postMessage({ type: SHUTDOWN_ACK_SIGNAL });
        } catch {
          void 0;
        }
      }
    })();
    return shutdownPromise;
  }

  function getApp(): Promise<WorkerAppLike | null> {
    if (!appPromise) {
      const pending = (async (): Promise<WorkerAppLike | null> => {
        const lock = await acquireLock({
          signal: shutdownAbortController.signal,
          onStolen: () => {
            console.warn("[spherse-worker] worker runtime lock stolen; shutting down");
            void handleShutdown().finally(() => {
              try {
                workerScope.postMessage({ type: ERROR_SIGNAL, message: "worker runtime lock stolen" });
              } catch {
                void 0;
              }
              try {
                workerScope.close();
              } catch {
                void 0;
              }
            });
          },
        });
        if (lock.stolen) {
          console.warn("[spherse-worker] recovered stale worker runtime lock via steal");
        }
        if (shuttingDown) {
          lock.release();
          return null;
        }
        workerLock = lock;
        try {
          const app = await createApp();
          if (shuttingDown) {
            await app.dispose().catch(() => {});
            releaseWorkerLock();
            return null;
          }
          return app;
        } catch (err) {
          releaseWorkerLock();
          throw err;
        }
      })().catch((err) => {
        if (appPromise === pending) appPromise = null;
        throw err;
      });
      appPromise = pending;
    }
    return appPromise;
  }

  workerScope.addEventListener("message", (ev: MessageEvent) => {
    const data = ev.data as { type?: unknown; id?: unknown } | undefined;
    if (data?.type === SHUTDOWN_SIGNAL) {
      void handleShutdown();
      return;
    }
    if (data?.type === PING_SIGNAL) {
      if (shuttingDown) return;
      try {
        workerScope.postMessage({ type: PONG_SIGNAL, id: data.id });
      } catch {
        void 0;
      }
    }
  });

  void getApp()
    .then((app) => {
      if (shuttingDown || !app) return;
      app.attachPort(workerScope);
    })
    .catch((err) => {
      if (shuttingDown) return;
      console.error({ err }, "browser rpc app init failed");
      const message = err instanceof Error ? err.message : String(err);
      try {
        workerScope.postMessage({ type: ERROR_SIGNAL, message });
      } catch {
        void 0;
      }
    });

  return true;
}
