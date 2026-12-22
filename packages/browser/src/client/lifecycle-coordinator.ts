import { createResumeProbeScheduler } from "@spherse/app/resume-probe-scheduler";
import type { AcquireInstanceOptions, AcquireInstanceResult, BrowserInstanceLease } from "./instance-lock.js";

const DEFAULT_RESUME_DEBOUNCE_MS = 1_500;

export interface LifecycleWindowTarget {
  addEventListener(type: "pagehide" | "pageshow" | "online", listener: (ev: Event) => void): void;
  removeEventListener(type: "pagehide" | "pageshow" | "online", listener: (ev: Event) => void): void;
}

export interface LifecycleDocumentTarget {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export interface BrowserLifecycleSession {
  readonly lease: BrowserInstanceLease;
  readonly onTakenOver: () => Promise<void>;
}

export interface BrowserLifecycleCoordinatorOptions {
  readonly acquireLock: (options?: AcquireInstanceOptions) => Promise<AcquireInstanceResult>;
  readonly suspendRuntime: () => void;
  readonly resumeRuntime: () => void;
  readonly probeRuntime: () => void;
  readonly gracefulStopRuntime?: () => Promise<void>;
  readonly checkSwUpdate?: () => void;
  readonly onError?: (err: unknown) => void;
  readonly debounceMs?: number;
  readonly now?: () => number;
  readonly windowTarget?: LifecycleWindowTarget | null;
  readonly documentTarget?: LifecycleDocumentTarget | null;
}

export interface BrowserLifecycleCoordinator {
  bindSession(session: BrowserLifecycleSession): () => void;
  onForegroundResume(listener: () => void): () => void;
  prepareForOAuthNavigate(): Promise<void>;
  isSuspended(): boolean;
  dispose(): void;
}

interface ActiveSessionState {
  lease: BrowserInstanceLease;
  readonly onTakenOver: () => Promise<void>;
  readonly triggerTakenOver: () => Promise<void>;
  unsubTakeover: () => void;
  takeoverPromise: Promise<void> | null;
  reacquirePromise: Promise<void> | null;
  detached: boolean;
}

function defaultWindowTarget(): LifecycleWindowTarget | null {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return null;
  return window as unknown as LifecycleWindowTarget;
}

function defaultDocumentTarget(): LifecycleDocumentTarget | null {
  if (typeof document === "undefined" || typeof document.addEventListener !== "function") return null;
  return document;
}

export function createBrowserLifecycleCoordinator(
  options: BrowserLifecycleCoordinatorOptions,
): BrowserLifecycleCoordinator {
  const now = options.now ?? (() => Date.now());
  const scheduler = createResumeProbeScheduler({
    hiddenThresholdMs: 0,
    debounceMs: options.debounceMs ?? DEFAULT_RESUME_DEBOUNCE_MS,
  });
  const win = options.windowTarget !== undefined ? options.windowTarget : defaultWindowTarget();
  const doc = options.documentTarget !== undefined ? options.documentTarget : defaultDocumentTarget();

  if (doc?.visibilityState === "hidden") {
    scheduler.onVisibilityChange("hidden", now());
  }

  let disposed = false;
  let isSuspendedByPagehide = false;
  let activeSession: ActiveSessionState | null = null;
  const foregroundResumeListeners = new Set<() => void>();

  const reportError = (err: unknown): void => {
    if (!disposed) {
      options.onError?.(err);
    }
  };

  const notifyForegroundResume = (): void => {
    for (const listener of [...foregroundResumeListeners]) {
      try {
        listener();
      } catch (err) {
        reportError(err);
      }
    }
  };

  const finishForegroundResume = (session: ActiveSessionState): void => {
    if (
      disposed ||
      session !== activeSession ||
      session.detached ||
      session.takeoverPromise !== null ||
      isSuspendedByPagehide
    ) {
      return;
    }
    notifyForegroundResume();
    try {
      options.checkSwUpdate?.();
    } catch (err) {
      reportError(err);
    }
  };

  const runForegroundResume = (): Promise<void> => {
    if (
      disposed ||
      isSuspendedByPagehide ||
      !activeSession ||
      activeSession.detached ||
      activeSession.takeoverPromise !== null
    ) {
      return Promise.resolve();
    }

    const session = activeSession;
    if (session.lease.isActive()) {
      options.resumeRuntime();
      options.probeRuntime();
      finishForegroundResume(session);
      return Promise.resolve();
    }

    if (session.reacquirePromise) {
      return session.reacquirePromise;
    }

    let p: Promise<void> | null = null;
    p = (async () => {
      try {
        let result: AcquireInstanceResult;
        try {
          result = await options.acquireLock({
            onTakenOver: session.triggerTakenOver,
          });
        } catch (err) {
          reportError(err);
          if (!disposed && !session.detached && !isSuspendedByPagehide && session === activeSession) {
            await session.triggerTakenOver();
          }
          return;
        }

        if (result.status !== "acquired") {
          if (!disposed && !session.detached && !isSuspendedByPagehide && session === activeSession) {
            await session.triggerTakenOver();
          }
          return;
        }

        if (session.takeoverPromise) {
          try {
            await session.takeoverPromise;
          } finally {
            result.lease.release();
          }
          return;
        }
        if (disposed || session.detached || isSuspendedByPagehide || session !== activeSession) {
          result.lease.release();
          return;
        }

        session.unsubTakeover();
        session.unsubTakeover = () => {};
        session.lease = result.lease;
        const unsub = result.lease.onTakenOver(session.triggerTakenOver);
        if (disposed || session.detached || session.takeoverPromise !== null) {
          unsub();
        } else {
          session.unsubTakeover = unsub;
        }

        if (!result.lease.isActive()) {
          try {
            await session.triggerTakenOver();
          } finally {
            result.lease.release();
          }
          return;
        }
        if (session.takeoverPromise) {
          try {
            await session.takeoverPromise;
          } finally {
            result.lease.release();
          }
          return;
        }
        if (disposed || session.detached || isSuspendedByPagehide || session !== activeSession) {
          result.lease.release();
          return;
        }

        options.resumeRuntime();
        options.probeRuntime();
        finishForegroundResume(session);
      } finally {
        if (session.reacquirePromise === p) {
          session.reacquirePromise = null;
        }
      }
    })();

    session.reacquirePromise = p;
    return p;
  };

  const triggerResumeSafe = (): void => {
    try {
      void runForegroundResume().catch((err) => {
        reportError(err);
      });
    } catch (err) {
      reportError(err);
    }
  };

  const onPageHide = (): void => {
    if (disposed) return;
    scheduler.onPageHide();
    isSuspendedByPagehide = true;
    try {
      options.suspendRuntime();
    } finally {
      if (activeSession && !activeSession.detached && activeSession.takeoverPromise === null) {
        activeSession.lease.release();
      }
    }
  };

  const onVisibilityChange = (): void => {
    if (disposed || !doc) return;
    if (doc.visibilityState === "hidden") {
      scheduler.onVisibilityChange("hidden", now());
      return;
    }
    if (doc.visibilityState === "visible") {
      isSuspendedByPagehide = false;
      if (scheduler.onVisibilityChange("visible", now())) {
        triggerResumeSafe();
      }
    }
  };

  const onPageShow = (event: Event): void => {
    if (disposed) return;
    const persisted = Boolean((event as PageTransitionEvent).persisted);
    if (!persisted && !isSuspendedByPagehide && doc?.visibilityState === "hidden") {
      return;
    }
    isSuspendedByPagehide = false;
    if (scheduler.onPageShow(persisted, now())) {
      triggerResumeSafe();
    }
  };

  const onOnline = (): void => {
    if (disposed) return;
    if (isSuspendedByPagehide || doc?.visibilityState === "hidden") return;
    if (scheduler.onOnline(now())) {
      triggerResumeSafe();
    }
  };

  if (doc) {
    doc.addEventListener("visibilitychange", onVisibilityChange);
  }
  if (win) {
    win.addEventListener("pagehide", onPageHide);
    win.addEventListener("pageshow", onPageShow);
    win.addEventListener("online", onOnline);
  }

  return {
    bindSession(session) {
      if (disposed) {
        session.lease.release();
        return () => {};
      }
      if (activeSession) {
        activeSession.detached = true;
        activeSession.unsubTakeover();
        activeSession.unsubTakeover = () => {};
        activeSession = null;
      }

      const sessionState: ActiveSessionState = {
        lease: session.lease,
        onTakenOver: session.onTakenOver,
        triggerTakenOver: () => {
          if (disposed || sessionState.detached) return Promise.resolve();
          if (sessionState.takeoverPromise) return sessionState.takeoverPromise;
          sessionState.unsubTakeover();
          sessionState.unsubTakeover = () => {};
          let resolveGate!: () => void;
          const gate = new Promise<void>((resolve) => {
            resolveGate = resolve;
          });
          sessionState.takeoverPromise = gate;
          let raw: Promise<void>;
          try {
            raw = Promise.resolve(sessionState.onTakenOver());
          } catch (err) {
            raw = Promise.reject(err);
          }
          void raw
            .catch((err) => {
              reportError(err);
            })
            .finally(() => {
              resolveGate();
            });
          return gate;
        },
        unsubTakeover: () => {},
        takeoverPromise: null,
        reacquirePromise: null,
        detached: false,
      };

      activeSession = sessionState;

      const unsub = session.lease.onTakenOver(sessionState.triggerTakenOver);
      if (disposed || sessionState.detached || sessionState.takeoverPromise !== null) {
        unsub();
      } else {
        sessionState.unsubTakeover = unsub;
      }

      if (!session.lease.isActive() && sessionState.takeoverPromise === null) {
        void sessionState.triggerTakenOver();
      } else if (sessionState.takeoverPromise === null && isSuspendedByPagehide) {
        try {
          options.suspendRuntime();
        } finally {
          session.lease.release();
        }
      }

      return () => {
        if (sessionState.detached) return;
        sessionState.detached = true;
        sessionState.unsubTakeover();
        sessionState.unsubTakeover = () => {};
        if (activeSession === sessionState) {
          activeSession = null;
        }
      };
    },
    onForegroundResume(listener) {
      if (disposed) return () => {};
      foregroundResumeListeners.add(listener);
      return () => {
        foregroundResumeListeners.delete(listener);
      };
    },
    async prepareForOAuthNavigate() {
      if (disposed) return;
      await options.gracefulStopRuntime?.();
    },
    isSuspended() {
      return isSuspendedByPagehide;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (activeSession) {
        activeSession.detached = true;
        activeSession.unsubTakeover();
        activeSession.unsubTakeover = () => {};
        activeSession = null;
      }
      foregroundResumeListeners.clear();
      if (doc) {
        doc.removeEventListener("visibilitychange", onVisibilityChange);
      }
      if (win) {
        win.removeEventListener("pagehide", onPageHide);
        win.removeEventListener("pageshow", onPageShow);
        win.removeEventListener("online", onOnline);
      }
    },
  };
}
