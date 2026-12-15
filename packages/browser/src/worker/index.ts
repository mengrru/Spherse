import "./polyfills.js";
import { BrowserRpcApp, type RpcMessagePort } from "./rpc-app.js";

const ERROR_SIGNAL = "spherse-worker-error";
const SHUTDOWN_SIGNAL = "spherse-worker-shutdown";
const SHUTDOWN_ACK_SIGNAL = "spherse-worker-shutdown-ack";
const PING_SIGNAL = "spherse-worker-ping";
const PONG_SIGNAL = "spherse-worker-pong";

let appPromise: Promise<BrowserRpcApp> | null = null;
let shuttingDown = false;

function getApp(): Promise<BrowserRpcApp> {
  if (!appPromise) {
    const pending = BrowserRpcApp.create().catch((err) => {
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
    try {
      workerPort.postMessage({ type: PONG_SIGNAL, id: data.id });
    } catch {
      void 0;
    }
  }
});

void getApp()
  .then((app) => {
    if (shuttingDown) return;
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
