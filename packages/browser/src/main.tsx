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
import { setupBrowserResumeProbe } from "./client/browser-resume-probe.js";
import {
  probeDefaultRuntimeWorker,
  resumeDefaultRuntimeWorker,
  RpcWorkerTransport,
  shutdownDefaultRuntimeWorker,
  suspendDefaultRuntimeWorker,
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
      onBeforePagehideRelease: suspendDefaultRuntimeWorker,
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
            onBeforePagehideRelease: suspendDefaultRuntimeWorker,
          });
          if (result.status !== "acquired") return false;
          mountApp(result.lease);
          return true;
        }
      : undefined;

  root.render(<SingleInstanceGate mode={mode} onTakeover={handleTakeover} onRetry={handleRetry} />);
}

function mountApp(lease: BrowserInstanceLease): void {
  let activeLease = lease;
  let takeoverPromise: Promise<void> | null = null;
  let reacquirePromise: Promise<void> | null = null;
  let activeAuthDispose: (() => void) | undefined;
  let disposeResumeProbe: (() => void) | undefined;

  const handleTakenOver = (): Promise<void> => {
    if (takeoverPromise) return takeoverPromise;
    takeoverPromise = (async () => {
      disposeResumeProbe?.();
      disposeResumeProbe = undefined;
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

  activeLease.onTakenOver(handleTakenOver);
  if (!activeLease.isActive()) {
    void handleTakenOver();
    return;
  }

  unmountActiveRoot();
  resumeDefaultRuntimeWorker();
  setLocalRuntimeTransportFactory(() => new RpcWorkerTransport());
  const bridge = createBrowserHostBridge();
  activeAuthDispose = bridge.auth?.dispose;

  disposeResumeProbe = setupBrowserResumeProbe({
    onResume: () => {
      if (takeoverPromise) return;
      if (activeLease.isActive()) {
        resumeDefaultRuntimeWorker();
        probeDefaultRuntimeWorker();
        return;
      }
      if (reacquirePromise) return;
      reacquirePromise = (async () => {
        try {
          const result = await acquireBrowserInstanceLock({
            onBeforePagehideRelease: suspendDefaultRuntimeWorker,
            onTakenOver: handleTakenOver,
          });
          if (result.status === "acquired") {
            if (takeoverPromise) {
              result.lease.release();
              return;
            }
            activeLease = result.lease;
            if (!activeLease.isActive()) {
              await handleTakenOver();
              return;
            }
            resumeDefaultRuntimeWorker();
            probeDefaultRuntimeWorker();
            return;
          }
          await handleTakenOver();
        } catch (err) {
          console.error("[spherse] browser resume lock reacquisition failed", err);
          await handleTakenOver();
        } finally {
          reacquirePromise = null;
        }
      })();
    },
  });

  activeRoot = createAppRoot(bridge);
  void bridge.auth?.getAuthState();
}

async function bootBrowserApp(): Promise<void> {
  try {
    const result = await acquireBrowserInstanceLock({
      onBeforePagehideRelease: suspendDefaultRuntimeWorker,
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
