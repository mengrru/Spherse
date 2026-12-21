import { storageKeyScope } from "../storage-scope.js";

export const DEFAULT_WORKER_LOCK_WAIT_MS = 5_000;

export interface WorkerRuntimeLock {
  readonly stolen: boolean;
  release(): void;
}

export interface AcquireWorkerRuntimeLockOptions {
  readonly lockName?: string;
  readonly signal?: AbortSignal;
  readonly waitTimeoutMs?: number;
  readonly onStolen?: () => void;
}

export function defaultWorkerRuntimeLockName(): string {
  return `spherse:worker-runtime${storageKeyScope()}`;
}

function createAbortError(): Error {
  if (typeof DOMException === "function") {
    return new DOMException("Worker runtime lock acquisition aborted", "AbortError");
  }
  const err = new Error("Worker runtime lock acquisition aborted");
  err.name = "AbortError";
  return err;
}

function isAbortError(err: unknown): boolean {
  return (err as { name?: unknown } | null)?.name === "AbortError";
}

function isUnsupportedLockError(err: unknown): boolean {
  const name = (err as { name?: unknown } | null)?.name;
  return name === "SecurityError" || name === "NotSupportedError";
}

function createFallbackLock(): WorkerRuntimeLock {
  return {
    stolen: false,
    release: () => {},
  };
}

function requestStealLock(
  lockName: string,
  signal: AbortSignal | undefined,
  onStolen: (() => void) | undefined,
): Promise<WorkerRuntimeLock> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise<WorkerRuntimeLock>((resolve, reject) => {
    let settled = false;
    let granted = false;
    let released = false;
    let releaseLockFn: (() => void) | null = null;

    const release = (): void => {
      if (released) return;
      released = true;
      releaseLockFn?.();
    };

    const cleanupSignal = (): void => {
      signal?.removeEventListener("abort", onCallerAbort);
    };

    const onCallerAbort = (): void => {
      if (settled) return;
      settled = true;
      cleanupSignal();
      reject(createAbortError());
    };

    if (signal) {
      signal.addEventListener("abort", onCallerAbort, { once: true });
    }

    let requestPromise: Promise<unknown>;
    try {
      requestPromise = navigator.locks.request(
        lockName,
        { mode: "exclusive", steal: true },
        () =>
          new Promise<void>((releaseLock) => {
            releaseLockFn = releaseLock;
            cleanupSignal();
            if (settled || signal?.aborted) {
              release();
              if (!settled) {
                settled = true;
                reject(createAbortError());
              }
              return;
            }
            granted = true;
            settled = true;
            resolve({ stolen: true, release });
          }),
      );
    } catch (err) {
      cleanupSignal();
      if (settled) return;
      settled = true;
      if (isUnsupportedLockError(err)) {
        resolve(createFallbackLock());
        return;
      }
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    requestPromise.catch((err: unknown) => {
      cleanupSignal();
      if (granted) {
        if (!released && isAbortError(err)) {
          release();
          try {
            onStolen?.();
          } catch {
            void 0;
          }
        }
        return;
      }
      if (settled) return;
      settled = true;
      if (isUnsupportedLockError(err)) {
        resolve(createFallbackLock());
        return;
      }
      reject(err instanceof Error ? err : new Error(String(err)));
    });
  });
}

export async function acquireWorkerRuntimeLock(
  options: AcquireWorkerRuntimeLockOptions = {},
): Promise<WorkerRuntimeLock> {
  const { signal, onStolen } = options;
  if (signal?.aborted) {
    throw createAbortError();
  }
  if (typeof navigator === "undefined" || typeof navigator.locks?.request !== "function") {
    return createFallbackLock();
  }
  const lockName = options.lockName ?? defaultWorkerRuntimeLockName();
  const rawWaitMs = options.waitTimeoutMs ?? DEFAULT_WORKER_LOCK_WAIT_MS;
  const hasWaitTimeout = Number.isFinite(rawWaitMs) && rawWaitMs > 0;

  return new Promise<WorkerRuntimeLock>((resolve, reject) => {
    let settled = false;
    let granted = false;
    let released = false;
    let callerAborted = false;
    let waitTimedOut = false;
    let releaseLockFn: (() => void) | null = null;
    let waitTimer: ReturnType<typeof setTimeout> | null = null;

    const release = (): void => {
      if (released) return;
      released = true;
      releaseLockFn?.();
    };

    const waitController = hasWaitTimeout ? new AbortController() : null;
    const onCallerAbort = (): void => {
      callerAborted = true;
      waitController?.abort();
    };

    const cleanupWait = (): void => {
      if (waitTimer !== null) {
        clearTimeout(waitTimer);
        waitTimer = null;
      }
      if (waitController && signal) {
        signal.removeEventListener("abort", onCallerAbort);
      }
    };

    if (waitController) {
      if (signal) {
        signal.addEventListener("abort", onCallerAbort, { once: true });
      }
      waitTimer = setTimeout(() => {
        waitTimer = null;
        if (!granted && !callerAborted) {
          waitTimedOut = true;
          waitController.abort();
        }
      }, rawWaitMs);
    }

    const effectiveSignal = waitController ? waitController.signal : signal;

    let requestPromise: Promise<unknown>;
    try {
      requestPromise = navigator.locks.request(
        lockName,
        { mode: "exclusive", ...(effectiveSignal ? { signal: effectiveSignal } : {}) },
        () =>
          new Promise<void>((releaseLock) => {
            releaseLockFn = releaseLock;
            cleanupWait();
            if (settled || callerAborted || signal?.aborted) {
              release();
              if (!settled) {
                settled = true;
                reject(createAbortError());
              }
              return;
            }
            granted = true;
            settled = true;
            resolve({ stolen: false, release });
          }),
      );
    } catch (err) {
      cleanupWait();
      if (settled) return;
      settled = true;
      if (isUnsupportedLockError(err)) {
        resolve(createFallbackLock());
        return;
      }
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    requestPromise.catch((err: unknown) => {
      cleanupWait();
      if (granted) {
        if (!released && isAbortError(err)) {
          release();
          try {
            onStolen?.();
          } catch {
            void 0;
          }
        }
        return;
      }
      if (settled) return;
      if (callerAborted || signal?.aborted) {
        settled = true;
        reject(createAbortError());
        return;
      }
      if (waitTimedOut && isAbortError(err)) {
        requestStealLock(lockName, signal, onStolen).then(
          (lock) => {
            if (settled) {
              lock.release();
              return;
            }
            settled = true;
            resolve(lock);
          },
          (stealErr: unknown) => {
            if (settled) return;
            settled = true;
            reject(stealErr instanceof Error ? stealErr : new Error(String(stealErr)));
          },
        );
        return;
      }
      settled = true;
      if (isUnsupportedLockError(err)) {
        resolve(createFallbackLock());
        return;
      }
      reject(err instanceof Error ? err : new Error(String(err)));
    });
  });
}
