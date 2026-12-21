import { storageKeyScope } from "../storage-scope.js";

export interface WorkerRuntimeLock {
  release(): void;
}

export interface AcquireWorkerRuntimeLockOptions {
  readonly lockName?: string;
  readonly signal?: AbortSignal;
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

function isUnsupportedLockError(err: unknown): boolean {
  const name = (err as { name?: unknown } | null)?.name;
  return name === "SecurityError" || name === "NotSupportedError";
}

function createFallbackLock(): WorkerRuntimeLock {
  return {
    release: () => {},
  };
}

export async function acquireWorkerRuntimeLock(
  options: AcquireWorkerRuntimeLockOptions = {},
): Promise<WorkerRuntimeLock> {
  const { signal } = options;
  if (signal?.aborted) {
    throw createAbortError();
  }
  if (typeof navigator === "undefined" || typeof navigator.locks?.request !== "function") {
    return createFallbackLock();
  }
  const lockName = options.lockName ?? defaultWorkerRuntimeLockName();

  return new Promise<WorkerRuntimeLock>((resolve, reject) => {
    let settled = false;
    let requestPromise: Promise<unknown>;
    try {
      requestPromise = navigator.locks.request(
        lockName,
        { mode: "exclusive", ...(signal ? { signal } : {}) },
        () =>
          new Promise<void>((releaseLock) => {
            let released = false;
            const release = (): void => {
              if (released) return;
              released = true;
              releaseLock();
            };
            if (settled || signal?.aborted) {
              release();
              if (!settled) {
                settled = true;
                reject(createAbortError());
              }
              return;
            }
            settled = true;
            resolve({ release });
          }),
      );
    } catch (err) {
      if (isUnsupportedLockError(err)) {
        settled = true;
        resolve(createFallbackLock());
        return;
      }
      settled = true;
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    requestPromise.catch((err: unknown) => {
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
