import type { AcquireInstanceOptions, AcquireInstanceResult, BrowserInstanceLease } from "./instance-lock.js";

const DEFAULT_RESUME_DEBOUNCE_MS = 1_500;

export interface BrowserResumeProbeOptions {
  readonly onResume: () => void;
  readonly debounceMs?: number;
  readonly now?: () => number;
}

export function setupBrowserResumeProbe(options: BrowserResumeProbeOptions): () => void {
  const debounceMs = options.debounceMs ?? DEFAULT_RESUME_DEBOUNCE_MS;
  const now = options.now ?? (() => Date.now());
  let hasBeenHidden = false;
  let lastResumeAt = Number.NEGATIVE_INFINITY;

  const triggerResume = () => {
    const current = now();
    if (current - lastResumeAt < debounceMs) return;
    lastResumeAt = current;
    options.onResume();
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      hasBeenHidden = true;
      return;
    }
    if (document.visibilityState === "visible" && hasBeenHidden) {
      hasBeenHidden = false;
      triggerResume();
    }
  };

  const onPageHide = () => {
    hasBeenHidden = true;
    lastResumeAt = Number.NEGATIVE_INFINITY;
  };

  const onPageShow = (event: PageTransitionEvent) => {
    if (!event.persisted && !hasBeenHidden) return;
    hasBeenHidden = false;
    triggerResume();
  };

  const onOnline = () => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    triggerResume();
  };

  const hasDocument = typeof document !== "undefined" && typeof document.addEventListener === "function";
  const hasWindow = typeof window !== "undefined" && typeof window.addEventListener === "function";

  if (hasDocument) {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  if (hasWindow) {
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("online", onOnline);
  }

  return () => {
    if (hasDocument) {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    if (hasWindow) {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("online", onOnline);
    }
  };
}

export interface BrowserResumeHandlerOptions {
  readonly getLease: () => BrowserInstanceLease;
  readonly setLease: (lease: BrowserInstanceLease) => void;
  readonly getTakeoverPromise: () => Promise<void> | null;
  readonly onTakenOver: () => Promise<void>;
  readonly acquireLock: (options: AcquireInstanceOptions) => Promise<AcquireInstanceResult>;
  readonly onBeforePagehideRelease: () => void;
  readonly resumeWorker: () => void;
  readonly probeWorker: () => void;
  readonly onError?: (err: unknown) => void;
}

export function createBrowserResumeHandler(options: BrowserResumeHandlerOptions): () => Promise<void> {
  let reacquirePromise: Promise<void> | null = null;

  return () => {
    if (options.getTakeoverPromise()) return Promise.resolve();
    if (options.getLease().isActive()) {
      options.resumeWorker();
      options.probeWorker();
      return Promise.resolve();
    }
    if (reacquirePromise) return reacquirePromise;
    reacquirePromise = (async () => {
      try {
        const result = await options.acquireLock({
          onBeforePagehideRelease: options.onBeforePagehideRelease,
          onTakenOver: options.onTakenOver,
        });
        if (result.status === "acquired") {
          const pendingTakeover = options.getTakeoverPromise();
          if (pendingTakeover) {
            try {
              await pendingTakeover;
            } finally {
              result.lease.release();
            }
            return;
          }
          options.setLease(result.lease);
          if (!result.lease.isActive()) {
            await options.onTakenOver();
            return;
          }
          options.resumeWorker();
          options.probeWorker();
          return;
        }
        await options.onTakenOver();
      } catch (err) {
        options.onError?.(err);
        await options.onTakenOver();
      } finally {
        reacquirePromise = null;
      }
    })();
    return reacquirePromise;
  };
}
