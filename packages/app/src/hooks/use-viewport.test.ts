import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { stubMatchMedia, type MatchMediaController } from "../test/match-media";
import { getViewport, useViewport } from "./use-viewport";

const NARROW_QUERY = "(max-width: 767px)";

describe("useViewport", () => {
  let media: MatchMediaController | null = null;

  afterEach(() => {
    media?.restore();
    media = null;
  });

  it("synchronously reflects narrow viewport on first render", () => {
    media = stubMatchMedia({ [NARROW_QUERY]: true });
    expect(getViewport()).toBe("narrow");
    const { result } = renderHook(() => useViewport());
    expect(result.current).toBe("narrow");
  });

  it("updates when matchMedia emits a change event", () => {
    media = stubMatchMedia({ [NARROW_QUERY]: false });
    const { result } = renderHook(() => useViewport());
    expect(result.current).toBe("wide");

    act(() => {
      media!.setViewport("narrow");
    });
    expect(result.current).toBe("narrow");

    act(() => {
      media!.setViewport("wide");
    });
    expect(result.current).toBe("wide");
  });

  it("shares a single matchMedia listener across subscribers and cleans up on unmount", () => {
    media = stubMatchMedia({ [NARROW_QUERY]: false });
    const first = renderHook(() => useViewport());
    const second = renderHook(() => useViewport());
    expect(media.listenerCount(NARROW_QUERY)).toBe(1);

    first.unmount();
    expect(media.listenerCount(NARROW_QUERY)).toBe(1);

    second.unmount();
    expect(media.listenerCount(NARROW_QUERY)).toBe(0);
  });

  it("rebinds automatically when window.matchMedia is replaced between tests", () => {
    media = stubMatchMedia({ [NARROW_QUERY]: false });
    const hook = renderHook(() => useViewport());
    expect(hook.result.current).toBe("wide");

    const nextMedia = stubMatchMedia({ [NARROW_QUERY]: true });
    expect(getViewport()).toBe("narrow");
    act(() => {
      nextMedia.setViewport("narrow");
    });
    expect(hook.result.current).toBe("narrow");

    hook.unmount();
    nextMedia.restore();
  });

  it("falls back to wide when window.matchMedia is unavailable", () => {
    const original = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: undefined,
    });
    try {
      expect(getViewport()).toBe("wide");
      const { result } = renderHook(() => useViewport());
      expect(result.current).toBe("wide");
    } finally {
      Object.defineProperty(window, "matchMedia", {
        writable: true,
        configurable: true,
        value: original,
      });
    }
  });
});
