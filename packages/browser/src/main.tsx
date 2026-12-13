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
import {
  disposeDefaultRuntimeWorker,
  RpcWorkerTransport,
  shutdownDefaultRuntimeWorker,
} from "./client/runtime-transport.js";
import { SingleInstanceGate } from "./SingleInstanceGate.js";

if (typeof navigator !== "undefined" && "serviceWorker" in navigator && navigator.serviceWorker) {
  if (import.meta.env.MODE === "production") {
    void navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL, type: "module" })
      .catch(() => {});
  } else {
    void navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}src/sw/index.ts`, { type: "module", scope: import.meta.env.BASE_URL })
      .catch(() => {});
  }
}

let activeRoot: Root | null = null;

function unmountActiveRoot(): void {
  if (!activeRoot) return;
  activeRoot.unmount();
  activeRoot = null;
}

function renderGate(mode: "blocked" | "taken-over"): void {
  const rootEl = document.getElementById("root");
  if (!rootEl) throw new Error("root element not found");
  unmountActiveRoot();
  const root = createRoot(rootEl);
  activeRoot = root;

  const handleTakeover = async (): Promise<boolean> => {
    const result = await requestBrowserInstanceTakeover({
      onBeforePagehideRelease: disposeDefaultRuntimeWorker,
    });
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
          const result = await acquireBrowserInstanceLock({
            onBeforePagehideRelease: disposeDefaultRuntimeWorker,
          });
          if (result.status !== "acquired") return false;
          mountApp(result.lease);
          return true;
        }
      : undefined;

  root.render(<SingleInstanceGate mode={mode} onTakeover={handleTakeover} onRetry={handleRetry} />);
}

function mountApp(lease: BrowserInstanceLease): void {
  let takenOverHandled = false;
  let activeAuthDispose: (() => void) | undefined;
  lease.onTakenOver(async () => {
    if (takenOverHandled) return;
    takenOverHandled = true;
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
  });
  if (!lease.isActive()) {
    if (!takenOverHandled) {
      takenOverHandled = true;
      renderGate("taken-over");
    }
    return;
  }
  unmountActiveRoot();
  setLocalRuntimeTransportFactory(() => new RpcWorkerTransport());
  const bridge = createBrowserHostBridge();
  activeAuthDispose = bridge.auth?.dispose;
  activeRoot = createAppRoot(bridge);
  void bridge.auth?.getAuthState();
}

async function bootBrowserApp(): Promise<void> {
  try {
    const result = await acquireBrowserInstanceLock({
      onBeforePagehideRelease: disposeDefaultRuntimeWorker,
    });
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
