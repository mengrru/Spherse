import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { createBrowserLifecycleCoordinator } from "../client/lifecycle-coordinator.js";
import {
  acquireBrowserInstanceLock,
  requestBrowserInstanceTakeover,
  type AcquireInstanceOptions,
  type AcquireInstanceResult,
  type BrowserInstanceLease,
} from "../client/instance-lock.js";

function setVisibilityState(state: DocumentVisibilityState): () => void {
  const desc = Object.getOwnPropertyDescriptor(document, "visibilityState");
  Object.defineProperty(document, "visibilityState", {
    value: state,
    configurable: true,
  });
  return () => {
    if (desc) {
      Object.defineProperty(document, "visibilityState", desc);
    } else {
      delete (document as { visibilityState?: unknown }).visibilityState;
    }
  };
}

interface FakeLease extends BrowserInstanceLease {
  readonly releaseSpy: Mock<() => void>;
  triggerTakeover(): Promise<void>;
}

function createFakeLease(active = true, onRelease?: () => void): FakeLease {
  let isActive = active;
  const handlers = new Set<() => Promise<void> | void>();
  const releaseSpy: Mock<() => void> = vi.fn();
  const release = () => {
    isActive = false;
    handlers.clear();
    releaseSpy();
    onRelease?.();
  };
  return {
    tabId: "tab-test",
    isActive: () => isActive,
    onTakenOver: (handler) => {
      if (!isActive) return () => {};
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    release,
    releaseSpy,
    async triggerTakeover() {
      isActive = false;
      for (const h of [...handlers]) {
        await h();
      }
      release();
    },
  };
}

describe("createBrowserLifecycleCoordinator", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    for (const fn of cleanups.splice(0).reverse()) fn();
  });

  it("runs pagehide in deterministic order (suspendRuntime -> lease.release) and avoids duplicate suspend", () => {
    cleanups.push(setVisibilityState("visible"));
    const order: string[] = [];
    const lease = createFakeLease(true, () => {
      order.push("lease-release");
    });

    const coordinator = createBrowserLifecycleCoordinator({
      acquireLock: vi.fn(),
      suspendRuntime: () => order.push("suspend-runtime"),
      resumeRuntime: vi.fn(),
      probeRuntime: vi.fn(),
    });
    cleanups.push(() => coordinator.dispose());

    coordinator.bindSession({ lease, onTakenOver: vi.fn(async () => {}) });
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));

    expect(order).toEqual(["suspend-runtime", "lease-release"]);
    expect(lease.isActive()).toBe(false);
    expect(coordinator.isSuspended()).toBe(true);
  });

  it("ignores initial non-persisted pageshow, fires hidden -> visible once, and debounces rapid repeats", () => {
    cleanups.push(setVisibilityState("visible"));
    let clock = 10_000;
    const order: string[] = [];
    const lease = createFakeLease(true);

    const coordinator = createBrowserLifecycleCoordinator({
      acquireLock: vi.fn(),
      suspendRuntime: vi.fn(),
      resumeRuntime: () => order.push("resume"),
      probeRuntime: () => order.push("probe"),
      checkSwUpdate: () => order.push("sw-update"),
      debounceMs: 1_500,
      now: () => clock,
    });
    cleanups.push(() => coordinator.dispose());

    coordinator.bindSession({ lease, onTakenOver: vi.fn(async () => {}) });
    coordinator.onForegroundResume(() => order.push("auth-resume"));

    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    expect(order).toEqual([]);

    setVisibilityState("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(order).toEqual([]);

    clock += 200;
    setVisibilityState("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(order).toEqual(["resume", "probe", "auth-resume", "sw-update"]);

    clock += 100;
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    expect(order).toEqual(["resume", "probe", "auth-resume", "sw-update"]);
  });

  it("ignores online while pagehide-suspended without poisoning debounce for subsequent pageshow", async () => {
    cleanups.push(setVisibilityState("visible"));
    let clock = 1_000;
    const lease1 = createFakeLease(true);
    const lease2 = createFakeLease(true);
    const acquireLock = vi.fn(async (): Promise<AcquireInstanceResult> => ({
      status: "acquired",
      lease: lease2,
    }));
    const order: string[] = [];

    const coordinator = createBrowserLifecycleCoordinator({
      acquireLock,
      suspendRuntime: () => order.push("suspend"),
      resumeRuntime: () => order.push("resume"),
      probeRuntime: () => order.push("probe"),
      checkSwUpdate: () => order.push("sw-update"),
      debounceMs: 1_500,
      now: () => clock,
    });
    cleanups.push(() => coordinator.dispose());

    coordinator.bindSession({ lease: lease1, onTakenOver: vi.fn(async () => {}) });
    coordinator.onForegroundResume(() => order.push("auth-resume"));

    window.dispatchEvent(new Event("online"));
    expect(order).toEqual(["resume", "probe", "auth-resume", "sw-update"]);
    order.length = 0;

    clock = 1_100;
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
    expect(order).toEqual(["suspend"]);
    expect(lease1.isActive()).toBe(false);
    order.length = 0;

    clock = 1_200;
    window.dispatchEvent(new Event("online"));
    await Promise.resolve();
    expect(acquireLock).not.toHaveBeenCalled();
    expect(order).toEqual([]);

    clock = 1_300;
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    await vi.waitFor(() => {
      expect(order).toEqual(["resume", "probe", "auth-resume", "sw-update"]);
    });
    expect(acquireLock).toHaveBeenCalledTimes(1);
    expect(coordinator.isSuspended()).toBe(false);
  });

  it("handles pagehide before bindSession by immediately suspending and releasing lease, then reacquires lock on pageshow", async () => {
    cleanups.push(setVisibilityState("visible"));
    const order: string[] = [];
    const initialLease = createFakeLease(true, () => {
      order.push("initial-lease-release");
    });
    const recoveredLease = createFakeLease(true);
    const acquireLock = vi.fn(async (): Promise<AcquireInstanceResult> => ({
      status: "acquired",
      lease: recoveredLease,
    }));

    const coordinator = createBrowserLifecycleCoordinator({
      acquireLock,
      suspendRuntime: () => order.push("suspend"),
      resumeRuntime: () => order.push("resume"),
      probeRuntime: () => order.push("probe"),
    });
    cleanups.push(() => coordinator.dispose());

    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
    expect(coordinator.isSuspended()).toBe(true);
    order.length = 0;

    coordinator.bindSession({ lease: initialLease, onTakenOver: vi.fn(async () => {}) });
    expect(order).toEqual(["suspend", "initial-lease-release"]);
    expect(initialLease.isActive()).toBe(false);
    expect(coordinator.isSuspended()).toBe(true);

    order.length = 0;
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    await vi.waitFor(() => {
      expect(order).toEqual(["resume", "probe"]);
    });
    expect(acquireLock).toHaveBeenCalledTimes(1);
    expect(coordinator.isSuspended()).toBe(false);
  });

  it("releases newly acquired lease without resuming if pagehide fires mid-reacquire, and deduplicates bounce before resolve", async () => {
    cleanups.push(setVisibilityState("visible"));
    let clock = 1_000;
    const oldLease = createFakeLease(true);
    const leaseOnSuspend = createFakeLease(true);
    const leaseOnBounce = createFakeLease(true);
    let resolveAcquire!: (res: AcquireInstanceResult) => void;
    const acquireLock = vi.fn(
      () =>
        new Promise<AcquireInstanceResult>((resolve) => {
          resolveAcquire = resolve;
        }),
    );
    const resumeRuntime = vi.fn();
    const authResume = vi.fn();

    const coordinator = createBrowserLifecycleCoordinator({
      acquireLock,
      suspendRuntime: vi.fn(),
      resumeRuntime,
      probeRuntime: vi.fn(),
      debounceMs: 1_500,
      now: () => clock,
    });
    cleanups.push(() => coordinator.dispose());

    coordinator.bindSession({ lease: oldLease, onTakenOver: vi.fn(async () => {}) });
    coordinator.onForegroundResume(authResume);

    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
    expect(oldLease.isActive()).toBe(false);

    clock += 100;
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    expect(acquireLock).toHaveBeenCalledTimes(1);

    clock += 100;
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
    resolveAcquire({ status: "acquired", lease: leaseOnSuspend });
    await vi.waitFor(() => {
      expect(leaseOnSuspend.releaseSpy).toHaveBeenCalledTimes(1);
    });
    expect(resumeRuntime).not.toHaveBeenCalled();
    expect(authResume).not.toHaveBeenCalled();

    clock += 100;
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    expect(acquireLock).toHaveBeenCalledTimes(2);
    clock += 50;
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
    clock += 50;
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    expect(acquireLock).toHaveBeenCalledTimes(2);
    resolveAcquire({ status: "acquired", lease: leaseOnBounce });

    await vi.waitFor(() => {
      expect(resumeRuntime).toHaveBeenCalledTimes(1);
    });
    expect(authResume).toHaveBeenCalledTimes(1);
    expect(leaseOnBounce.releaseSpy).not.toHaveBeenCalled();
  });

  it("awaits in-flight takeoverPromise before releasing newly acquired lock during reacquire", async () => {
    cleanups.push(setVisibilityState("visible"));
    const order: string[] = [];
    const oldLease = createFakeLease(true);
    const acquiredLease = createFakeLease(true, () => {
      order.push("release-acquired");
    });

    let resolveTakeover!: () => void;
    let resolveAcquire!: (res: AcquireInstanceResult) => void;
    let capturedOnTakenOver: (() => Promise<void> | void) | undefined;

    const coordinator = createBrowserLifecycleCoordinator({
      acquireLock: (opts?: AcquireInstanceOptions) => {
        capturedOnTakenOver = opts?.onTakenOver;
        return new Promise<AcquireInstanceResult>((resolve) => {
          resolveAcquire = resolve;
        });
      },
      suspendRuntime: vi.fn(),
      resumeRuntime: vi.fn(),
      probeRuntime: vi.fn(),
    });
    cleanups.push(() => coordinator.dispose());

    coordinator.bindSession({
      lease: oldLease,
      onTakenOver: () =>
        new Promise<void>((resolve) => {
          resolveTakeover = () => {
            order.push("takeover-finished");
            resolve();
          };
        }),
    });

    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    expect(capturedOnTakenOver).toBeDefined();

    void capturedOnTakenOver?.();
    resolveAcquire({ status: "acquired", lease: acquiredLease });
    await Promise.resolve();
    await Promise.resolve();
    expect(acquiredLease.releaseSpy).not.toHaveBeenCalled();

    resolveTakeover();
    await vi.waitFor(() => {
      expect(order).toEqual(["takeover-finished", "release-acquired"]);
    });
  });

  it("does not trigger onTakenOver or leak lock if checkSwUpdate or resumeRuntime throws after lock reacquisition", async () => {
    cleanups.push(setVisibilityState("visible"));
    const oldLease = createFakeLease(true);
    const nextLease = createFakeLease(true);
    const onTakenOver = vi.fn(async () => {});
    const onError = vi.fn();
    const listener2 = vi.fn();

    const coordinator = createBrowserLifecycleCoordinator({
      acquireLock: vi.fn(async () => ({ status: "acquired" as const, lease: nextLease })),
      suspendRuntime: vi.fn(),
      resumeRuntime: vi.fn(),
      probeRuntime: vi.fn(),
      checkSwUpdate: () => {
        throw new Error("sw update boom");
      },
      onError,
    });
    cleanups.push(() => coordinator.dispose());

    coordinator.bindSession({ lease: oldLease, onTakenOver });
    coordinator.onForegroundResume(() => {
      throw new Error("listener 1 boom");
    });
    coordinator.onForegroundResume(listener2);

    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));

    await vi.waitFor(() => {
      expect(listener2).toHaveBeenCalledTimes(1);
    });
    expect(onError).toHaveBeenCalledTimes(2);
    expect(onTakenOver).not.toHaveBeenCalled();
    expect(nextLease.isActive()).toBe(true);
  });

  it("triggers onTakenOver for already-inactive lease and when reacquire is blocked or throws, and normalizes onTakenOver rejections", async () => {
    cleanups.push(setVisibilityState("visible"));
    const authResume = vi.fn();
    const initialTakenOver = vi.fn(async () => {
      throw new Error("takeover boom");
    });
    const onError = vi.fn();

    const inactiveCoord = createBrowserLifecycleCoordinator({
      acquireLock: vi.fn(),
      suspendRuntime: vi.fn(),
      resumeRuntime: vi.fn(),
      probeRuntime: vi.fn(),
      onError,
    });
    cleanups.push(() => inactiveCoord.dispose());
    inactiveCoord.onForegroundResume(authResume);
    inactiveCoord.bindSession({ lease: createFakeLease(false), onTakenOver: initialTakenOver });
    await vi.waitFor(() => {
      expect(initialTakenOver).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledTimes(1);
    });
    expect(authResume).not.toHaveBeenCalled();

    const onTakenOver = vi.fn(async () => {});
    const activeLease = createFakeLease(true);
    const blockedCoord = createBrowserLifecycleCoordinator({
      acquireLock: vi.fn(async () => ({ status: "blocked" as const })),
      suspendRuntime: vi.fn(),
      resumeRuntime: vi.fn(),
      probeRuntime: vi.fn(),
    });
    cleanups.push(() => blockedCoord.dispose());
    blockedCoord.onForegroundResume(authResume);
    blockedCoord.bindSession({ lease: activeLease, onTakenOver });
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    await vi.waitFor(() => {
      expect(onTakenOver).toHaveBeenCalledTimes(1);
    });
    expect(authResume).not.toHaveBeenCalled();

    const activeLease2 = createFakeLease(true);
    const errorCoord = createBrowserLifecycleCoordinator({
      acquireLock: vi.fn(async () => {
        throw new Error("lock boom");
      }),
      suspendRuntime: vi.fn(),
      resumeRuntime: vi.fn(),
      probeRuntime: vi.fn(),
      onError,
    });
    cleanups.push(() => errorCoord.dispose());
    errorCoord.onForegroundResume(authResume);
    errorCoord.bindSession({ lease: activeLease2, onTakenOver });
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    await vi.waitFor(() => {
      expect(onTakenOver).toHaveBeenCalledTimes(2);
    });
    expect(onError).toHaveBeenCalledTimes(2);
    expect(authResume).not.toHaveBeenCalled();
  });

  it("releases stale reacquired lease on unbind/rebind and releases lease passed to bindSession after dispose", async () => {
    cleanups.push(setVisibilityState("visible"));
    let resolveAcquire!: (res: AcquireInstanceResult) => void;
    const oldLease = createFakeLease(true);
    const staleAcquired = createFakeLease(true);
    const resumeRuntime = vi.fn();

    const coordinator = createBrowserLifecycleCoordinator({
      acquireLock: () =>
        new Promise<AcquireInstanceResult>((resolve) => {
          resolveAcquire = resolve;
        }),
      suspendRuntime: vi.fn(),
      resumeRuntime,
      probeRuntime: vi.fn(),
    });
    cleanups.push(() => coordinator.dispose());

    const unbind = coordinator.bindSession({ lease: oldLease, onTakenOver: vi.fn(async () => {}) });
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));

    unbind();
    resolveAcquire({ status: "acquired", lease: staleAcquired });
    await vi.waitFor(() => {
      expect(staleAcquired.releaseSpy).toHaveBeenCalledTimes(1);
    });
    expect(resumeRuntime).not.toHaveBeenCalled();

    coordinator.dispose();
    const afterDisposeLease = createFakeLease(true);
    coordinator.bindSession({ lease: afterDisposeLease, onTakenOver: vi.fn(async () => {}) });
    expect(afterDisposeLease.releaseSpy).toHaveBeenCalledTimes(1);
  });

  it("preserves hidden state across initial background pageshow and probes on first focus", async () => {
    cleanups.push(setVisibilityState("hidden"));
    const resumeRuntime = vi.fn();
    const gracefulStopRuntime = vi.fn(async () => {});
    const coordinator = createBrowserLifecycleCoordinator({
      acquireLock: vi.fn(),
      suspendRuntime: vi.fn(),
      resumeRuntime,
      probeRuntime: vi.fn(),
      gracefulStopRuntime,
    });
    cleanups.push(() => coordinator.dispose());

    coordinator.bindSession({ lease: createFakeLease(true), onTakenOver: vi.fn(async () => {}) });

    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    window.dispatchEvent(new Event("online"));
    expect(resumeRuntime).not.toHaveBeenCalled();

    setVisibilityState("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(resumeRuntime).toHaveBeenCalledTimes(1);

    await coordinator.prepareForOAuthNavigate();
    expect(gracefulStopRuntime).toHaveBeenCalledTimes(1);

    coordinator.dispose();
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    window.dispatchEvent(new Event("online"));
    expect(resumeRuntime).toHaveBeenCalledTimes(1);
  });

  it("integrates with real acquireBrowserInstanceLock and requestBrowserInstanceTakeover", async () => {
    cleanups.push(setVisibilityState("visible"));
    const lockName = `coord-int-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const first = await acquireBrowserInstanceLock({ lockName, timeoutMs: 200 });
    expect(first.status).toBe("acquired");
    if (first.status !== "acquired") return;
    cleanups.push(() => first.lease.release());

    const order: string[] = [];
    const coordinator = createBrowserLifecycleCoordinator({
      acquireLock: (opts) => acquireBrowserInstanceLock({ ...opts, lockName, timeoutMs: 200 }),
      suspendRuntime: () => order.push("suspend"),
      resumeRuntime: () => order.push("resume"),
      probeRuntime: () => order.push("probe"),
    });
    cleanups.push(() => coordinator.dispose());

    coordinator.bindSession({
      lease: first.lease,
      onTakenOver: async () => {
        order.push("taken-over");
      },
    });

    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
    expect(first.lease.isActive()).toBe(false);

    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    await vi.waitFor(() => {
      expect(order).toEqual(["suspend", "resume", "probe"]);
    });

    const second = await requestBrowserInstanceTakeover({ lockName, timeoutMs: 2_000 });
    expect(second.status).toBe("acquired");
    if (second.status === "acquired") {
      cleanups.push(() => second.lease.release());
    }
    expect(order).toEqual(["suspend", "resume", "probe", "taken-over"]);
  });
});
