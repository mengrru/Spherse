import "./polyfills.js";
import { OpfsFsPort } from "@spherse/core";
import { BrowserRpcApp, type RpcMessagePort } from "./rpc-app.js";
import { acquireWorkerRuntimeLock, type WorkerRuntimeLock } from "./worker-lock.js";

const ERROR_SIGNAL = "spherse-worker-error";
const CLOSED_SIGNAL = "spherse-worker-closed";
const SHUTDOWN_SIGNAL = "spherse-worker-shutdown";
const SHUTDOWN_ACK_SIGNAL = "spherse-worker-shutdown-ack";
const PING_SIGNAL = "spherse-worker-ping";
const PONG_SIGNAL = "spherse-worker-pong";
const OPFS_STALL_THRESHOLD_MS = 15_000;

let appPromise: Promise<BrowserRpcApp | null> | null = null;
let workerLock: WorkerRuntimeLock | null = null;
let shuttingDown = false;
const shutdownAbortController = new AbortController();

function releaseWorkerLock(): void {
  const lock = workerLock;
  workerLock = null;
  lock?.release();
}

function getApp(): Promise<BrowserRpcApp | null> {
  if (!appPromise) {
    const pending = (async (): Promise<BrowserRpcApp | null> => {
      const lock = await acquireWorkerRuntimeLock({
        signal: shutdownAbortController.signal,
        onStolen: () => {
          if (shuttingDown) return;
          shuttingDown = true;
          shutdownAbortController.abort();
          releaseWorkerLock();
          console.warn("[spherse-worker] worker runtime lock stolen; closing");
          try {
            workerPort.postMessage({ type: CLOSED_SIGNAL, reason: "lock-stolen" });
          } catch {
            void 0;
          }
          try {
            self.close();
          } catch {
            void 0;
          }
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
        const app = await BrowserRpcApp.create();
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

const workerPort = self as unknown as RpcMessagePort;

async function handleShutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  shutdownAbortController.abort();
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
      workerPort.postMessage({ type: SHUTDOWN_ACK_SIGNAL });
    } catch {
      void 0;
    }
  }
}

self.addEventListener("message", (ev: MessageEvent) => {
  const data = ev.data as { type?: unknown; id?: unknown } | undefined;
  if (data?.type === SHUTDOWN_SIGNAL) {
    void handleShutdown();
    return;
  }
  if (data?.type === PING_SIGNAL) {
    if (shuttingDown) return;
    const activeOpMs = OpfsFsPort.getActiveOpDurationMs();
    if (activeOpMs >= OPFS_STALL_THRESHOLD_MS) {
      console.warn("[spherse-worker] withholding pong due to stalled OPFS operation", {
        activeOpMs,
      });
      return;
    }
    try {
      workerPort.postMessage({ type: PONG_SIGNAL, id: data.id });
    } catch {
      void 0;
    }
  }
});

void getApp()
  .then((app) => {
    if (shuttingDown || !app) return;
    app.attachPort(workerPort);
  })
  .catch((err) => {
    if (shuttingDown) return;
    console.error({ err }, "browser rpc app init failed");
    const message = err instanceof Error ? err.message : String(err);
    try {
      workerPort.postMessage({ type: ERROR_SIGNAL, message });
    } catch {
      void 0;
    }
  });
