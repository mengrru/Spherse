import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserResumeHandler, setupBrowserResumeProbe } from "../client/browser-resume-probe.js";
import type { BrowserInstanceLease } from "../client/instance-lock.js";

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

describe("setupBrowserResumeProbe", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    for (const fn of cleanups.splice(0).reverse()) fn();
  });

  it("ignores initial non-persisted pageshow and fires on hidden -> visible transition", () => {
    const restoreVisibility = setVisibilityState("visible");
    cleanups.push(restoreVisibility);

    let clock = 10_000;
    const onResume = vi.fn();
    cleanups.push(setupBrowserResumeProbe({ onResume, debounceMs: 1_500, now: () => clock }));

    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    expect(onResume).not.toHaveBeenCalled();

    setVisibilityState("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(onResume).not.toHaveBeenCalled();

    clock += 200;
    setVisibilityState("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(onResume).toHaveBeenCalledTimes(1);

    clock += 100;
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    expect(onResume).toHaveBeenCalledTimes(1);
  });

  it("resets debounce on pagehide so rapid suspend/resume is never swallowed", () => {
    const restoreVisibility = setVisibilityState("visible");
    cleanups.push(restoreVisibility);

    let clock = 1_000;
    const onResume = vi.fn();
    cleanups.push(setupBrowserResumeProbe({ onResume, debounceMs: 1_500, now: () => clock }));

    window.dispatchEvent(new Event("online"));
    expect(onResume).toHaveBeenCalledTimes(1);

    clock = 1_200;
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));

    clock = 1_600;
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    expect(onResume).toHaveBeenCalledTimes(2);
  });

  it("ignores online events while hidden and removes all listeners on cleanup", () => {
    const restoreVisibility = setVisibilityState("hidden");
    cleanups.push(restoreVisibility);

    let clock = 1_000;
    const onResume = vi.fn();
    const dispose = setupBrowserResumeProbe({ onResume, debounceMs: 1_500, now: () => clock });

    window.dispatchEvent(new Event("online"));
    expect(onResume).not.toHaveBeenCalled();

    setVisibilityState("visible");
    window.dispatchEvent(new Event("online"));
    expect(onResume).toHaveBeenCalledTimes(1);

    dispose();
    clock += 5_000;
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    window.dispatchEvent(new Event("online"));
    expect(onResume).toHaveBeenCalledTimes(1);
  });
});

function createFakeLease(active: boolean): BrowserInstanceLease & { release: ReturnType<typeof vi.fn> } {
  let isActive = active;
  const release = vi.fn(() => {
    isActive = false;
  });
  return {
    tabId: "tab-test",
    isActive: () => isActive,
    onTakenOver: () => () => {},
    release,
  };
}

describe("createBrowserResumeHandler", () => {
  it("resumes and probes directly when current lease is active", async () => {
    const lease = createFakeLease(true);
    const acquireLock = vi.fn();
    const resumeWorker = vi.fn();
    const probeWorker = vi.fn();
    const onTakenOver = vi.fn(async () => {});

    const handleResume = createBrowserResumeHandler({
      getLease: () => lease,
      setLease: vi.fn(),
      getTakeoverPromise: () => null,
      onTakenOver,
      acquireLock,
      onBeforePagehideRelease: vi.fn(),
      resumeWorker,
      probeWorker,
    });

    await handleResume();
    expect(acquireLock).not.toHaveBeenCalled();
    expect(resumeWorker).toHaveBeenCalledTimes(1);
    expect(probeWorker).toHaveBeenCalledTimes(1);
    expect(onTakenOver).not.toHaveBeenCalled();
  });

  it("reacquires lock, updates lease, and probes worker after pagehide release", async () => {
    let currentLease = createFakeLease(false);
    const nextLease = createFakeLease(true);
    const resumeWorker = vi.fn();
    const probeWorker = vi.fn();
    const onTakenOver = vi.fn(async () => {});

    const handleResume = createBrowserResumeHandler({
      getLease: () => currentLease,
      setLease: (lease) => {
        currentLease = lease as typeof currentLease;
      },
      getTakeoverPromise: () => null,
      onTakenOver,
      acquireLock: vi.fn(async () => ({ status: "acquired" as const, lease: nextLease })),
      onBeforePagehideRelease: vi.fn(),
      resumeWorker,
      probeWorker,
    });

    await handleResume();
    expect(currentLease).toBe(nextLease);
    expect(resumeWorker).toHaveBeenCalledTimes(1);
    expect(probeWorker).toHaveBeenCalledTimes(1);
    expect(onTakenOver).not.toHaveBeenCalled();
  });

  it("awaits in-flight takeoverPromise before releasing newly acquired lock", async () => {
    const order: string[] = [];
    const oldLease = createFakeLease(false);
    const acquiredLease = createFakeLease(true);
    acquiredLease.release.mockImplementation(() => {
      order.push("release-acquired");
    });

    let resolveTakeover!: () => void;
    let takeoverPromise: Promise<void> | null = null;
    let resolveAcquire!: (res: { status: "acquired"; lease: BrowserInstanceLease }) => void;

    const handleResume = createBrowserResumeHandler({
      getLease: () => oldLease,
      setLease: vi.fn(),
      getTakeoverPromise: () => takeoverPromise,
      onTakenOver: vi.fn(async () => {}),
      acquireLock: () =>
        new Promise((resolve) => {
          resolveAcquire = resolve;
        }),
      onBeforePagehideRelease: vi.fn(),
      resumeWorker: vi.fn(),
      probeWorker: vi.fn(),
    });

    const resumePromise = handleResume();
    takeoverPromise = new Promise<void>((resolve) => {
      resolveTakeover = () => {
        order.push("takeover-finished");
        resolve();
      };
    });
    resolveAcquire({ status: "acquired", lease: acquiredLease });
    await Promise.resolve();
    await Promise.resolve();
    expect(acquiredLease.release).not.toHaveBeenCalled();

    resolveTakeover();
    await resumePromise;
    expect(order).toEqual(["takeover-finished", "release-acquired"]);
  });

  it("transitions to taken-over when lock reacquisition is blocked or throws", async () => {
    const oldLease = createFakeLease(false);
    const onTakenOver = vi.fn(async () => {});
    const onError = vi.fn();

    const blockedHandler = createBrowserResumeHandler({
      getLease: () => oldLease,
      setLease: vi.fn(),
      getTakeoverPromise: () => null,
      onTakenOver,
      acquireLock: vi.fn(async () => ({ status: "blocked" as const })),
      onBeforePagehideRelease: vi.fn(),
      resumeWorker: vi.fn(),
      probeWorker: vi.fn(),
    });
    await blockedHandler();
    expect(onTakenOver).toHaveBeenCalledTimes(1);

    const errorHandler = createBrowserResumeHandler({
      getLease: () => oldLease,
      setLease: vi.fn(),
      getTakeoverPromise: () => null,
      onTakenOver,
      acquireLock: vi.fn(async () => {
        throw new Error("lock boom");
      }),
      onBeforePagehideRelease: vi.fn(),
      resumeWorker: vi.fn(),
      probeWorker: vi.fn(),
      onError,
    });
    await errorHandler();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onTakenOver).toHaveBeenCalledTimes(2);
  });
});
