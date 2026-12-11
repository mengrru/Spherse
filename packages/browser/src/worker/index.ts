import "./polyfills.js";
import { BrowserRpcApp, type RpcMessagePort } from "./rpc-app.js";

const ERROR_SIGNAL = "spherse-worker-error";

interface SharedWorkerScope {
  onconnect: ((ev: MessageEvent) => void) | null;
}

let appPromise: Promise<BrowserRpcApp> | null = null;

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

function attachToPort(port: RpcMessagePort): void {
  void getApp()
    .then((app) => {
      app.attachPort(port);
    })
    .catch((err) => {
      console.error({ err }, "browser rpc app init failed");
      const message = err instanceof Error ? err.message : String(err);
      try {
        port.postMessage({ type: ERROR_SIGNAL, message });
      } catch {
        void 0;
      }
    });
}

if ("onconnect" in self) {
  (self as unknown as SharedWorkerScope).onconnect = (ev: MessageEvent) => {
    const port = ev.ports[0];
    if (!port) return;
    attachToPort(port);
  };
} else {
  attachToPort(self as unknown as RpcMessagePort);
}
