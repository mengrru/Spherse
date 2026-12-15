import { afterEach, describe, expect, it, vi } from "vitest";
import { setupBrowserResumeProbe } from "../client/browser-resume-probe.js";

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
