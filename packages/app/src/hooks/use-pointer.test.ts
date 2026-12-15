import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stubMatchMedia, type MatchMediaController } from "../test/match-media";
import { getPointer, usePointer } from "./use-pointer";

const COARSE_QUERY = "(pointer: coarse)";

describe("usePointer", () => {
  let media: MatchMediaController | null = null;

  afterEach(() => {
    media?.restore();
    media = null;
  });

  it("synchronously reflects coarse pointer on first render", () => {
    media = stubMatchMedia({ [COARSE_QUERY]: true });
    expect(getPointer()).toBe("coarse");
    const { result } = renderHook(() => usePointer());
    expect(result.current).toBe("coarse");
  });

  it("updates on change events and shares a single listener", () => {
    media = stubMatchMedia({ [COARSE_QUERY]: false });
    const first = renderHook(() => usePointer());
    const second = renderHook(() => usePointer());
    expect(first.result.current).toBe("fine");
    expect(media.listenerCount(COARSE_QUERY)).toBe(1);

    act(() => {
      media!.setPointer("coarse");
    });
    expect(first.result.current).toBe("coarse");
    expect(second.result.current).toBe("coarse");

    first.unmount();
    second.unmount();
    expect(media.listenerCount(COARSE_QUERY)).toBe(0);
  });

  it("rechecks pointer media query on pageshow when change event was missed", () => {
    let matches = false;
    const changeListeners = new Set<() => void>();
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: () =>
        ({
          get matches() {
            return matches;
          },
          media: COARSE_QUERY,
          addEventListener: (_type: string, fn: () => void) => changeListeners.add(fn),
          removeEventListener: (_type: string, fn: () => void) => changeListeners.delete(fn),
        }) as unknown as MediaQueryList,
    });

    const winRemoveSpy = vi.spyOn(window, "removeEventListener");
    const docRemoveSpy = vi.spyOn(document, "removeEventListener");
    try {
      const { result, unmount } = renderHook(() => usePointer());
      expect(result.current).toBe("fine");

      matches = true;
      act(() => {
        window.dispatchEvent(new Event("pageshow"));
      });
      expect(result.current).toBe("coarse");

      unmount();
      expect(changeListeners.size).toBe(0);
      expect(winRemoveSpy).toHaveBeenCalledWith("pageshow", expect.any(Function));
      expect(docRemoveSpy).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
    } finally {
      winRemoveSpy.mockRestore();
      docRemoveSpy.mockRestore();
      Object.defineProperty(window, "matchMedia", {
        writable: true,
        configurable: true,
        value: originalMatchMedia,
      });
    }
  });
});
