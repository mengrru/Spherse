import { describe, expect, it, vi } from "vitest";
import { acquireWorkerRuntimeLock } from "../worker/worker-lock.js";

function uniqueLock(prefix: string): string {
  return `test:${prefix}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
}

describe("acquireWorkerRuntimeLock", () => {
  it("serializes exclusive holders and hands off cleanly when the first holder releases", async () => {
    const lockName = uniqueLock("worker-serial");
    const order: string[] = [];

    const first = await acquireWorkerRuntimeLock({ lockName });
    order.push("first-acquired");

    let secondAcquired = false;
    const secondPromise = acquireWorkerRuntimeLock({ lockName }).then((lock) => {
      secondAcquired = true;
      order.push("second-acquired");
      return lock;
    });

    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(secondAcquired).toBe(false);

    first.release();
    first.release();
    const second = await secondPromise;
    try {
      expect(order).toEqual(["first-acquired", "second-acquired"]);
    } finally {
      second.release();
    }
  });

  it("rejects immediately when signal is already aborted even without waiting on Web Locks", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      acquireWorkerRuntimeLock({ lockName: uniqueLock("pre-aborted"), signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("aborts while waiting for a held lock without leaking the lock", async () => {
    const lockName = uniqueLock("mid-abort");
    const first = await acquireWorkerRuntimeLock({ lockName });
    const controller = new AbortController();
    const waiter = acquireWorkerRuntimeLock({ lockName, signal: controller.signal });

    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    await expect(waiter).rejects.toMatchObject({ name: "AbortError" });

    first.release();
    const third = await acquireWorkerRuntimeLock({ lockName });
    third.release();
  });

  it("falls back cleanly when navigator.locks is unavailable or throws SecurityError, while honoring pre-aborted signals", async () => {
    vi.spyOn(navigator, "locks", "get").mockReturnValue(undefined as unknown as LockManager);
    try {
      const lock = await acquireWorkerRuntimeLock({ lockName: uniqueLock("fallback") });
      expect(() => lock.release()).not.toThrow();

      const aborted = new AbortController();
      aborted.abort();
      await expect(
        acquireWorkerRuntimeLock({ lockName: uniqueLock("fallback-aborted"), signal: aborted.signal }),
      ).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      vi.restoreAllMocks();
    }

    vi.spyOn(navigator.locks, "request").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    try {
      const lock = await acquireWorkerRuntimeLock({ lockName: uniqueLock("security-fallback") });
      expect(() => lock.release()).not.toThrow();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("recovers a stuck exclusive lock via steal after waitTimeoutMs and notifies the previous holder via onStolen", async () => {
    const lockName = uniqueLock("worker-steal");
    let stolenCount = 0;
    const first = await acquireWorkerRuntimeLock({
      lockName,
      waitTimeoutMs: 5_000,
      onStolen: () => {
        stolenCount += 1;
      },
    });
    expect(first.stolen).toBe(false);

    const second = await acquireWorkerRuntimeLock({
      lockName,
      waitTimeoutMs: 60,
    });
    try {
      expect(second.stolen).toBe(true);
      await vi.waitFor(() => {
        expect(stolenCount).toBe(1);
      });
    } finally {
      second.release();
      first.release();
    }
  });

  it("does not steal when caller signal aborts before waitTimeoutMs", async () => {
    const lockName = uniqueLock("worker-no-steal-on-abort");
    let stolenCount = 0;
    const first = await acquireWorkerRuntimeLock({
      lockName,
      waitTimeoutMs: 5_000,
      onStolen: () => {
        stolenCount += 1;
      },
    });
    const controller = new AbortController();
    const waiter = acquireWorkerRuntimeLock({
      lockName,
      signal: controller.signal,
      waitTimeoutMs: 120,
    });

    await new Promise((resolve) => setTimeout(resolve, 25));
    controller.abort();
    await expect(waiter).rejects.toMatchObject({ name: "AbortError" });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(stolenCount).toBe(0);
    first.release();
  });

  it("disables timeout and steal when waitTimeoutMs is non-positive", async () => {
    const lockName = uniqueLock("worker-no-timeout");
    const first = await acquireWorkerRuntimeLock({ lockName, waitTimeoutMs: 0 });
    const controller = new AbortController();
    let acquired = false;
    const waiter = acquireWorkerRuntimeLock({
      lockName,
      signal: controller.signal,
      waitTimeoutMs: 0,
    }).then((lock) => {
      acquired = true;
      return lock;
    });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(acquired).toBe(false);
    controller.abort();
    await expect(waiter).rejects.toMatchObject({ name: "AbortError" });
    first.release();
  });

  it("notifies onStolen when a previously stolen lock is stolen again, and aborts cleanly if signal fires during phase 2 steal", async () => {
    const lockName = uniqueLock("worker-steal-chain");
    const first = await acquireWorkerRuntimeLock({ lockName, waitTimeoutMs: 5_000 });
    let secondStolen = 0;
    const second = await acquireWorkerRuntimeLock({
      lockName,
      waitTimeoutMs: 30,
      onStolen: () => {
        secondStolen += 1;
      },
    });
    expect(second.stolen).toBe(true);

    const third = await acquireWorkerRuntimeLock({ lockName, waitTimeoutMs: 30 });
    expect(third.stolen).toBe(true);
    await vi.waitFor(() => {
      expect(secondStolen).toBe(1);
    });
    third.release();
    second.release();
    first.release();

    const phase2LockName = uniqueLock("worker-phase2-abort");
    const origRequest = navigator.locks.request.bind(navigator.locks);
    let releasePhase2Grant!: () => void;
    let phase2Released = false;
    const requestSpy = vi.spyOn(navigator.locks, "request").mockImplementation(((
      name: string,
      options: LockOptions,
      callback: LockGrantedCallback<unknown>,
    ) => {
      if (name === phase2LockName && options?.steal) {
        return new Promise<void>((resolve) => {
          releasePhase2Grant = () => {
            void Promise.resolve(callback({ name, mode: "exclusive" })).then(() => {
              phase2Released = true;
              resolve();
            });
          };
        });
      }
      return origRequest(name, options, callback);
    }) as typeof navigator.locks.request);

    try {
      const holder = await acquireWorkerRuntimeLock({ lockName: phase2LockName, waitTimeoutMs: 0 });
      const controller = new AbortController();
      const pending = acquireWorkerRuntimeLock({
        lockName: phase2LockName,
        signal: controller.signal,
        waitTimeoutMs: 25,
      });
      await vi.waitFor(() => {
        expect(releasePhase2Grant).toBeTypeOf("function");
      });
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      releasePhase2Grant();
      await vi.waitFor(() => {
        expect(phase2Released).toBe(true);
      });
      holder.release();
    } finally {
      requestSpy.mockRestore();
    }
  });
});
