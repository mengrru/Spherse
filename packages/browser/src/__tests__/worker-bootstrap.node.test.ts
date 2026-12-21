import { describe, expect, it, vi } from "vitest";
import {
  startBrowserWorker,
  WORKER_BOOTED_SYMBOL,
  type WorkerAppLike,
  type WorkerScopeLike,
} from "../worker/bootstrap.js";
import type { AcquireWorkerRuntimeLockOptions, WorkerRuntimeLock } from "../worker/worker-lock.js";

function createFakeWorkerScope() {
  const listeners = new Set<(ev: MessageEvent) => void>();
  const posted: unknown[] = [];
  const close = vi.fn();
  const scope: WorkerScopeLike = {
    onmessage: null,
    onmessageerror: null,
    postMessage: vi.fn((msg: unknown) => {
      posted.push(msg);
    }),
    addEventListener: vi.fn((_type: "message", listener: (ev: MessageEvent) => void) => {
      listeners.add(listener);
    }),
    close,
  };
  return {
    scope,
    posted,
    close,
    listenerCount: () => listeners.size,
    emit(data: unknown) {
      for (const listener of [...listeners]) {
        listener({ data } as MessageEvent);
      }
    },
  };
}

describe("startBrowserWorker", () => {
  it("runs bootstrap strictly once per globalThis guardTarget, ignoring re-evaluation", async () => {
    const guardTarget: Record<symbol, unknown> = {};
    const fake = createFakeWorkerScope();
    const attachPort = vi.fn();
    const dispose = vi.fn(async () => {});
    const release = vi.fn();
    const acquireLock = vi.fn(async (): Promise<WorkerRuntimeLock> => ({ stolen: false, release }));
    const createApp = vi.fn(async (): Promise<WorkerAppLike> => ({ attachPort, dispose }));

    expect(startBrowserWorker({ guardTarget, scope: fake.scope, acquireLock, createApp })).toBe(true);
    expect(guardTarget[WORKER_BOOTED_SYMBOL]).toBe(true);
    expect(startBrowserWorker({ guardTarget, scope: fake.scope, acquireLock, createApp })).toBe(false);

    await vi.waitFor(() => expect(attachPort).toHaveBeenCalledTimes(1));
    expect(fake.listenerCount()).toBe(1);
    expect(acquireLock).toHaveBeenCalledTimes(1);
    expect(createApp).toHaveBeenCalledTimes(1);

    fake.emit({ type: "spherse-worker-ping", id: 7 });
    expect(fake.posted).toContainEqual({ type: "spherse-worker-pong", id: 7 });
  });

  it("awaits in-flight handleShutdown before posting ERROR_SIGNAL and closing on onStolen", async () => {
    const guardTarget: Record<symbol, unknown> = {};
    const fake = createFakeWorkerScope();
    let resolveDispose!: () => void;
    const dispose = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveDispose = resolve;
        }),
    );
    const attachPort = vi.fn();
    const release = vi.fn();
    let capturedOnStolen: (() => void) | undefined;
    const acquireLock = vi.fn(
      async (opts?: AcquireWorkerRuntimeLockOptions): Promise<WorkerRuntimeLock> => {
        capturedOnStolen = opts?.onStolen;
        return { stolen: false, release };
      },
    );
    const createApp = vi.fn(async (): Promise<WorkerAppLike> => ({ attachPort, dispose }));

    startBrowserWorker({ guardTarget, scope: fake.scope, acquireLock, createApp });
    await vi.waitFor(() => expect(attachPort).toHaveBeenCalledTimes(1));

    fake.emit({ type: "spherse-worker-shutdown" });
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));

    capturedOnStolen?.();
    await Promise.resolve();
    expect(fake.close).not.toHaveBeenCalled();

    resolveDispose();
    await vi.waitFor(() => expect(fake.close).toHaveBeenCalledTimes(1));
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(fake.posted).toEqual([
      { type: "spherse-worker-shutdown-ack" },
      { type: "spherse-worker-error", message: "worker runtime lock stolen" },
    ]);
  });

  it("releases worker lock and posts ERROR_SIGNAL when createApp fails", async () => {
    const guardTarget: Record<symbol, unknown> = {};
    const fake = createFakeWorkerScope();
    const release = vi.fn();
    const acquireLock = vi.fn(async (): Promise<WorkerRuntimeLock> => ({ stolen: false, release }));
    const createApp = vi.fn(async (): Promise<WorkerAppLike> => {
      throw new Error("OPFS init failed");
    });

    startBrowserWorker({ guardTarget, scope: fake.scope, acquireLock, createApp });

    await vi.waitFor(() =>
      expect(fake.posted).toEqual([
        { type: "spherse-worker-error", message: "OPFS init failed" },
      ]),
    );
    expect(release).toHaveBeenCalledTimes(1);
  });
});
