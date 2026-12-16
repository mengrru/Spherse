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
});
