import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acquireBrowserInstanceLock,
  requestBrowserInstanceTakeover,
  type BrowserInstanceLease,
} from "../client/instance-lock.js";

const leasesToRelease: BrowserInstanceLease[] = [];

function uniqueLock(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

afterEach(() => {
  for (const lease of leasesToRelease.splice(0)) {
    lease.release();
  }
  vi.unstubAllGlobals();
});

describe("browser single-instance Web Lock", () => {
  it("acquires an exclusive lock, blocks a second acquirer after grace period, and allows acquisition once released", async () => {
    const lockName = uniqueLock("lock-basic");
    const first = await acquireBrowserInstanceLock({ lockName, timeoutMs: 200 });
    expect(first.status).toBe("acquired");
    if (first.status !== "acquired") return;
    leasesToRelease.push(first.lease);
    expect(first.lease.isActive()).toBe(true);

    const second = await acquireBrowserInstanceLock({ lockName, timeoutMs: 120 });
    expect(second.status).toBe("blocked");

    first.lease.release();
    expect(first.lease.isActive()).toBe(false);

    const third = await acquireBrowserInstanceLock({ lockName, timeoutMs: 200 });
    expect(third.status).toBe("acquired");
    if (third.status === "acquired") leasesToRelease.push(third.lease);
  });

  it("transfers ownership cleanly on BroadcastChannel takeover request", async () => {
    const lockName = uniqueLock("lock-takeover");
    const first = await acquireBrowserInstanceLock({ lockName, timeoutMs: 200 });
    expect(first.status).toBe("acquired");
    if (first.status !== "acquired") return;
    leasesToRelease.push(first.lease);

    let takenOverCalled = 0;
    first.lease.onTakenOver(async () => {
      takenOverCalled += 1;
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    const second = await requestBrowserInstanceTakeover({ lockName, timeoutMs: 2_000 });
    expect(takenOverCalled).toBe(1);
    expect(first.lease.isActive()).toBe(false);
    expect(second.status).toBe("acquired");
    if (second.status === "acquired") {
      leasesToRelease.push(second.lease);
      expect(second.lease.isActive()).toBe(true);
    }
  });

  it("invokes onBeforePagehideRelease before releasing lock on non-persisted pagehide", async () => {
    const lockName = uniqueLock("lock-pagehide");
    const order: string[] = [];
    const first = await acquireBrowserInstanceLock({
      lockName,
      timeoutMs: 200,
      onBeforePagehideRelease: () => {
        order.push("worker-disposed");
      },
    });
    expect(first.status).toBe("acquired");
    if (first.status !== "acquired") return;
    leasesToRelease.push(first.lease);

    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
    expect(order).toEqual(["worker-disposed"]);
    expect(first.lease.isActive()).toBe(false);

    const next = await acquireBrowserInstanceLock({ lockName, timeoutMs: 200 });
    expect(next.status).toBe("acquired");
    if (next.status === "acquired") leasesToRelease.push(next.lease);
  });

  it("also releases lock and invokes onBeforePagehideRelease on persisted pagehide (bfcache)", async () => {
    const lockName = uniqueLock("lock-pagehide-bfcache");
    const order: string[] = [];
    const first = await acquireBrowserInstanceLock({
      lockName,
      timeoutMs: 200,
      onBeforePagehideRelease: () => {
        order.push("worker-disposed");
      },
    });
    expect(first.status).toBe("acquired");
    if (first.status !== "acquired") return;
    leasesToRelease.push(first.lease);

    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    expect(order).toEqual(["worker-disposed"]);
    expect(first.lease.isActive()).toBe(false);

    const next = await acquireBrowserInstanceLock({ lockName, timeoutMs: 200 });
    expect(next.status).toBe("acquired");
    if (next.status === "acquired") leasesToRelease.push(next.lease);
  });

  it("does not self-eject when requestBrowserInstanceTakeover acquires an already-free lock", async () => {
    const lockName = uniqueLock("lock-self-takeover");
    const res = await requestBrowserInstanceTakeover({ lockName, timeoutMs: 1_000 });
    expect(res.status).toBe("acquired");
    if (res.status !== "acquired") return;
    leasesToRelease.push(res.lease);

    let takenOverCalled = 0;
    res.lease.onTakenOver(() => {
      takenOverCalled += 1;
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(takenOverCalled).toBe(0);
    expect(res.lease.isActive()).toBe(true);
  });

  it("supports onTakenOver passed directly in acquire options without registration gap", async () => {
    const lockName = uniqueLock("lock-option-callback");
    let takenOverCalled = 0;
    const first = await acquireBrowserInstanceLock({
      lockName,
      timeoutMs: 200,
      onTakenOver: () => {
        takenOverCalled += 1;
      },
    });
    expect(first.status).toBe("acquired");
    if (first.status !== "acquired") return;
    leasesToRelease.push(first.lease);

    const second = await requestBrowserInstanceTakeover({ lockName, timeoutMs: 2_000 });
    expect(takenOverCalled).toBe(1);
    expect(first.lease.isActive()).toBe(false);
    expect(second.status).toBe("acquired");
    if (second.status === "acquired") leasesToRelease.push(second.lease);
  });

  it("degrades safely when navigator.locks is unavailable or throws SecurityError/NotSupportedError", async () => {
    const origLocks = navigator.locks;
    Object.defineProperty(navigator, "locks", { value: undefined, configurable: true });
    try {
      const res = await acquireBrowserInstanceLock({ lockName: uniqueLock("lock-fallback") });
      expect(res.status).toBe("acquired");
      if (res.status === "acquired") {
        expect(res.lease.isActive()).toBe(true);
        res.lease.release();
        expect(res.lease.isActive()).toBe(false);
      }

      Object.defineProperty(navigator, "locks", {
        value: {
          request: () => Promise.reject(new DOMException("blocked in opaque origin", "SecurityError")),
        },
        configurable: true,
      });
      const secRes = await acquireBrowserInstanceLock({ lockName: uniqueLock("lock-security-err") });
      expect(secRes.status).toBe("acquired");
      if (secRes.status === "acquired") secRes.lease.release();

      Object.defineProperty(navigator, "locks", {
        value: {
          request: () => {
            throw new DOMException("unsupported", "NotSupportedError");
          },
        },
        configurable: true,
      });
      const unsupportedRes = await acquireBrowserInstanceLock({ lockName: uniqueLock("lock-notsupported") });
      expect(unsupportedRes.status).toBe("acquired");
      if (unsupportedRes.status === "acquired") unsupportedRes.lease.release();
    } finally {
      Object.defineProperty(navigator, "locks", { value: origLocks, configurable: true });
    }
  });
});
