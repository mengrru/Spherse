import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { createBrowserLifecycleCoordinator } from "../client/lifecycle-coordinator.js";
import type { AcquireInstanceOptions, AcquireInstanceResult, BrowserInstanceLease } from "../client/instance-lock.js";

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
  readonly release: Mock<() => void>;
  triggerTakeover(): Promise<void>;
}

function createFakeLease(active = true): FakeLease {
  let isActive = active;
  const handlers = new Set<() => Promise<void> | void>();
  const release: Mock<() => void> = vi.fn(() => {
    isActive = false;
    handlers.clear();
  });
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
    const lease = createFakeLease(true);
    lease.release.mockImplementation(() => {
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

  it("handles pagehide before bindSession by immediately suspending and releasing lease, then recovers on pageshow", async () => {
    cleanups.push(setVisibilityState("visible"));
    const order: string[] = [];
    const initialLease = createFakeLease(true);
    const recoveredLease = createFakeLease(true);
    initialLease.release.mockImplementation(() => {
      order.push("initial-lease-release");
    });

    const coordinator = createBrowserLifecycleCoordinator({
      acquireLock: vi.fn(async () => ({ status: "acquired" as const, lease: recoveredLease })),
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
    expect(coordinator.isSuspended()).toBe(true);

    order.length = 0;
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    await vi.waitFor(() => {
      expect(order).toEqual(["resume", "probe"]);
    });
    expect(coordinator.isSuspended()).toBe(false);
  });

  it("releases newly acquired lease without resuming if pagehide fires mid-reacquire, and resumes if pageshow follows before resolve", async () => {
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
      expect(leaseOnSuspend.release).toHaveBeenCalledTimes(1);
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
    resolveAcquire({ status: "acquired", lease: leaseOnBounce });

    await vi.waitFor(() => {
      expect(resumeRuntime).toHaveBeenCalledTimes(1);
    });
    expect(authResume).toHaveBeenCalledTimes(1);
    expect(leaseOnBounce.release).not.toHaveBeenCalled();
  });

  it("awaits in-flight takeoverPromise before releasing newly acquired lock during reacquire", async () => {
    cleanups.push(setVisibilityState("visible"));
    const order: string[] = [];
    const oldLease = createFakeLease(true);
    const acquiredLease = createFakeLease(true);
    acquiredLease.release.mockImplementation(() => {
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
    expect(acquiredLease.release).not.toHaveBeenCalled();

    resolveTakeover();
    await vi.waitFor(() => {
      expect(order).toEqual(["takeover-finished", "release-acquired"]);
    });
  });

  it("triggers onTakenOver without calling onForegroundResume when reacquire is blocked or throws", async () => {
    cleanups.push(setVisibilityState("visible"));
    const authResume = vi.fn();
    const onTakenOver = vi.fn(async () => {});
    const onError = vi.fn();

    const blockedCoord = createBrowserLifecycleCoordinator({
      acquireLock: vi.fn(async () => ({ status: "blocked" as const })),
      suspendRuntime: vi.fn(),
      resumeRuntime: vi.fn(),
      probeRuntime: vi.fn(),
    });
    cleanups.push(() => blockedCoord.dispose());
    blockedCoord.onForegroundResume(authResume);
    blockedCoord.bindSession({ lease: createFakeLease(false), onTakenOver: vi.fn(async () => {}) });
    expect(authResume).not.toHaveBeenCalled();

    const activeLease = createFakeLease(true);
    const blockedCoord2 = createBrowserLifecycleCoordinator({
      acquireLock: vi.fn(async () => ({ status: "blocked" as const })),
      suspendRuntime: vi.fn(),
      resumeRuntime: vi.fn(),
      probeRuntime: vi.fn(),
    });
    cleanups.push(() => blockedCoord2.dispose());
    blockedCoord2.onForegroundResume(authResume);
    blockedCoord2.bindSession({ lease: activeLease, onTakenOver });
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
    expect(onError).toHaveBeenCalledTimes(1);
    expect(authResume).not.toHaveBeenCalled();
  });

  it("probes initially hidden background tab on first focus, delegates prepareForOAuthNavigate, and removes listeners on dispose", async () => {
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
});
