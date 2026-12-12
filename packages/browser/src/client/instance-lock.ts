import { storageKeyScope } from "../storage-scope.js";

export const INITIAL_LOCK_GRACE_MS = 400;
export const TAKEOVER_WAIT_MS = 5_000;

const TAKEOVER_REQUEST_TYPE = "takeover-request";

export interface BrowserInstanceLease {
  readonly tabId: string;
  isActive(): boolean;
  onTakenOver(handler: () => Promise<void> | void): () => void;
  release(): void;
}

export type AcquireInstanceResult =
  | { readonly status: "acquired"; readonly lease: BrowserInstanceLease }
  | { readonly status: "blocked" };

export interface AcquireInstanceOptions {
  readonly timeoutMs?: number;
  readonly lockName?: string;
  readonly tabId?: string;
  readonly onTakenOver?: () => Promise<void> | void;
  readonly onBeforePagehideRelease?: () => void;
}

export function defaultInstanceLockName(): string {
  return `spherse:browser-instance${storageKeyScope()}`;
}

function createTabId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function createChannel(name: string): BroadcastChannel | null {
  if (typeof BroadcastChannel !== "function") return null;
  try {
    return new BroadcastChannel(name);
  } catch {
    return null;
  }
}

function createFallbackLease(tabId: string): BrowserInstanceLease {
  let active = true;
  return {
    tabId,
    isActive: () => active,
    onTakenOver: () => () => {},
    release: () => {
      active = false;
    },
  };
}

function isUnsupportedLockError(err: unknown): boolean {
  const name = (err as { name?: unknown } | null)?.name;
  return name === "SecurityError" || name === "NotSupportedError";
}

export async function acquireBrowserInstanceLock(
  options: AcquireInstanceOptions = {},
): Promise<AcquireInstanceResult> {
  const lockName = options.lockName ?? defaultInstanceLockName();
  const timeoutMs = options.timeoutMs ?? INITIAL_LOCK_GRACE_MS;
  const tabId = options.tabId ?? createTabId();

  if (typeof navigator === "undefined" || typeof navigator.locks?.request !== "function") {
    return { status: "acquired", lease: createFallbackLease(tabId) };
  }

  return new Promise<AcquireInstanceResult>((resolve, reject) => {
    const controller = new AbortController();
    let settled = false;
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);

    let requestPromise: Promise<unknown>;
    try {
      requestPromise = navigator.locks.request(
        lockName,
        { mode: "exclusive", signal: controller.signal },
        () => {
          clearTimeout(timer);
          return new Promise<void>((releaseLock) => {
            let released = false;
            let takeoverTriggered = false;
            let takeoverRunning = false;
            const handlers = new Set<() => Promise<void> | void>();
            if (options.onTakenOver) {
              handlers.add(options.onTakenOver);
            }
            const channel = createChannel(lockName);

            const release = (): void => {
              if (released) return;
              released = true;
              if (typeof globalThis.removeEventListener === "function") {
                globalThis.removeEventListener("pagehide", onPagehide);
              }
              if (channel) {
                channel.onmessage = null;
                try {
                  channel.close();
                } catch {
                  void 0;
                }
              }
              handlers.clear();
              releaseLock();
            };

            const runTakeover = async (): Promise<void> => {
              if (takeoverRunning || released) return;
              takeoverRunning = true;
              const snapshot = [...handlers];
              for (const handler of snapshot) {
                try {
                  await handler();
                } catch {
                  void 0;
                }
              }
              release();
            };

            const onPagehide = (event: PageTransitionEvent): void => {
              if (event.persisted) return;
              try {
                options.onBeforePagehideRelease?.();
              } finally {
                release();
              }
            };

            if (typeof globalThis.addEventListener === "function") {
              globalThis.addEventListener("pagehide", onPagehide);
            }

            if (channel) {
              channel.onmessage = (ev: MessageEvent) => {
                const payload = ev.data as { type?: unknown; requesterId?: unknown } | undefined;
                if (payload?.type !== TAKEOVER_REQUEST_TYPE || payload.requesterId === tabId) return;
                if (takeoverTriggered || released) return;
                takeoverTriggered = true;
                if (handlers.size > 0) {
                  void runTakeover();
                }
              };
            }

            const lease: BrowserInstanceLease = {
              tabId,
              isActive: () => !released && !takeoverTriggered,
              onTakenOver: (handler) => {
                if (released) return () => {};
                handlers.add(handler);
                if (takeoverTriggered && !takeoverRunning) {
                  void runTakeover();
                }
                return () => {
                  handlers.delete(handler);
                };
              },
              release,
            };

            if (!settled) {
              settled = true;
              resolve({ status: "acquired", lease });
            } else {
              release();
            }
          });
        },
      );
    } catch (err) {
      clearTimeout(timer);
      if (isUnsupportedLockError(err)) {
        settled = true;
        resolve({ status: "acquired", lease: createFallbackLease(tabId) });
        return;
      }
      settled = true;
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    requestPromise.catch((err: unknown) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      if ((err as { name?: unknown } | null)?.name === "AbortError") {
        resolve({ status: "blocked" });
        return;
      }
      if (isUnsupportedLockError(err)) {
        resolve({ status: "acquired", lease: createFallbackLease(tabId) });
        return;
      }
      reject(err instanceof Error ? err : new Error(String(err)));
    });
  });
}

export async function requestBrowserInstanceTakeover(
  options: AcquireInstanceOptions = {},
): Promise<AcquireInstanceResult> {
  const lockName = options.lockName ?? defaultInstanceLockName();
  const timeoutMs = options.timeoutMs ?? TAKEOVER_WAIT_MS;
  const requesterId = options.tabId ?? createTabId();
  const channel = createChannel(lockName);
  try {
    channel?.postMessage({ type: TAKEOVER_REQUEST_TYPE, requesterId });
    return await acquireBrowserInstanceLock({
      ...options,
      lockName,
      timeoutMs,
      tabId: requesterId,
    });
  } finally {
    if (channel) {
      try {
        channel.close();
      } catch {
        void 0;
      }
    }
  }
}
