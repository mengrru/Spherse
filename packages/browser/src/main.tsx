import "./pwa.css";
import { createRoot, type Root } from "react-dom/client";
import { createAppRoot } from "@spherse/app/main";
import { disposeSharedRpcClients, setLocalRuntimeTransportFactory } from "@spherse/app/lib/rpc/shared";
import { createBrowserHostBridge } from "./host-bridge-browser.js";
import {
  acquireBrowserInstanceLock,
  requestBrowserInstanceTakeover,
  type BrowserInstanceLease,
} from "./client/instance-lock.js";
import { createBrowserLifecycleCoordinator } from "./client/lifecycle-coordinator.js";
import {
  gracefulStopDefaultRuntimeWorker,
  probeDefaultRuntimeWorker,
  readPreviewFromDefaultRuntimeWorker,
  resumeDefaultRuntimeWorker,
  RpcWorkerTransport,
  shutdownDefaultRuntimeWorker,
  suspendDefaultRuntimeWorker,
} from "./client/runtime-transport.js";
import { createSwPreviewBridge } from "./client/sw-preview-bridge.js";
import { SingleInstanceGate } from "./SingleInstanceGate.js";

if (typeof navigator !== "undefined" && "serviceWorker" in navigator && navigator.serviceWorker) {
  if (import.meta.env.MODE === "production") {
    void navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`, {
        scope: import.meta.env.BASE_URL,
        type: "module",
        updateViaCache: "none",
      })
      .catch(() => {});
  } else {
    void navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}src/sw/index.ts`, {
        type: "module",
        scope: import.meta.env.BASE_URL,
        updateViaCache: "none",
      })
      .catch(() => {});
  }
}

let activeRoot: Root | null = null;
const swPreviewBridge = createSwPreviewBridge(readPreviewFromDefaultRuntimeWorker);

function suspendRuntimeAndBridge(): void {
  swPreviewBridge.deactivate();
  suspendDefaultRuntimeWorker();
}

function resumeRuntimeAndBridge(): void {
  resumeDefaultRuntimeWorker();
  swPreviewBridge.activate();
}

function gracefulStopRuntimeAndBridge(): Promise<void> {
  swPreviewBridge.deactivate();
  return gracefulStopDefaultRuntimeWorker();
}

const lifecycle = createBrowserLifecycleCoordinator({
  acquireLock: acquireBrowserInstanceLock,
  suspendRuntime: suspendRuntimeAndBridge,
  resumeRuntime: resumeRuntimeAndBridge,
  probeRuntime: probeDefaultRuntimeWorker,
  gracefulStopRuntime: gracefulStopRuntimeAndBridge,
  checkSwUpdate: () => {
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator && navigator.serviceWorker) {
      void navigator.serviceWorker
        .getRegistration(import.meta.env.BASE_URL)
        .then((reg) => reg?.update())
        .catch(() => {});
    }
  },
  onError: (err) => {
    console.error("[spherse] browser resume lock reacquisition failed", err);
  },
});

function unmountActiveRoot(): void {
  if (!activeRoot) return;
  activeRoot.unmount();
  activeRoot = null;
}

function renderGate(mode: "blocked" | "taken-over"): void {
  swPreviewBridge.deactivate();
  const rootEl = document.getElementById("root");
  if (!rootEl) throw new Error("root element not found");
  unmountActiveRoot();
  const root = createRoot(rootEl);
  activeRoot = root;

  const handleTakeover = async (): Promise<boolean> => {
    const result = await requestBrowserInstanceTakeover();
    if (result.status !== "acquired") return false;
    if (mode === "taken-over") {
      result.lease.release();
      window.location.reload();
      return true;
    }
    mountApp(result.lease);
    return true;
  };

  const handleRetry =
    mode === "blocked"
      ? async (): Promise<boolean> => {
          const result = await acquireBrowserInstanceLock();
          if (result.status !== "acquired") return false;
          mountApp(result.lease);
          return true;
        }
      : undefined;

  root.render(<SingleInstanceGate mode={mode} onTakeover={handleTakeover} onRetry={handleRetry} />);
}

function mountApp(lease: BrowserInstanceLease): void {
  let takeoverPromise: Promise<void> | null = null;
  let activeAuthDispose: (() => void) | undefined;

  const handleTakenOver = (): Promise<void> => {
    if (takeoverPromise) return takeoverPromise;
    takeoverPromise = (async () => {
      swPreviewBridge.deactivate();
      activeAuthDispose?.();
      activeAuthDispose = undefined;
      const shutdownPromise = shutdownDefaultRuntimeWorker();
      disposeSharedRpcClients();
      try {
        renderGate("taken-over");
      } finally {
        disposeSharedRpcClients();
        await shutdownPromise;
      }
    })();
    return takeoverPromise;
  };

  lifecycle.bindSession({
    lease,
    onTakenOver: handleTakenOver,
  });

  if (takeoverPromise) {
    return;
  }

  unmountActiveRoot();
  if (!lifecycle.isSuspended()) {
    resumeRuntimeAndBridge();
  }
  setLocalRuntimeTransportFactory(() => new RpcWorkerTransport());
  const bridge = createBrowserHostBridge({
    onForegroundResume: (listener) => lifecycle.onForegroundResume(listener),
    onBeforeOAuthNavigate: () => lifecycle.prepareForOAuthNavigate(),
  });
  activeAuthDispose = bridge.auth?.dispose;

  activeRoot = createAppRoot(bridge);
  void bridge.auth?.getAuthState();
}

async function bootBrowserApp(): Promise<void> {
  try {
    const result = await acquireBrowserInstanceLock();
    if (result.status === "acquired") {
      mountApp(result.lease);
      return;
    }
    renderGate("blocked");
  } catch (err) {
    console.error("[spherse] browser boot failed", err);
    renderGate("blocked");
  }
}

void bootBrowserApp();
