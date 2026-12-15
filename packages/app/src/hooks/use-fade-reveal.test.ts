import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useFadeReveal } from "./use-fade-reveal";

describe("useFadeReveal", () => {
  it("starts hidden with CSS fallback and transitions to loaded on early load", () => {
    const { result } = renderHook(({ key }) => useFadeReveal(key), {
      initialProps: { key: "a" },
    });

    expect(result.current.phase).toBe("pending");
    expect(result.current.className).toContain("opacity-0");
    expect(result.current.className).toContain("motion-reduce:opacity-100");

    act(() => result.current.onLoad());

    expect(result.current.phase).toBe("loaded");
    expect(result.current.className).toContain("opacity-100");
    expect(result.current.className).toContain("transition-opacity");
    expect(result.current.className).toContain("motion-reduce:transition-none");
  });

  it("does not replay transition when onLoad arrives after fallback animation has started", () => {
    const { result } = renderHook(() => useFadeReveal("slow"));

    act(() => result.current.onAnimationStart());
    expect(result.current.phase).toBe("revealing");

    act(() => result.current.onLoad());
    expect(result.current.phase).toBe("revealing");

    act(() => result.current.onAnimationEnd());
    expect(result.current.phase).toBe("revealed");
    expect(result.current.className).toBe("opacity-100");
  });

  it("reveals immediately on error", () => {
    const { result } = renderHook(() => useFadeReveal("broken"));

    act(() => result.current.onError());
    expect(result.current.phase).toBe("revealed");
    expect(result.current.className).toBe("opacity-100");
  });

  it("resets back to pending with an alternated fallback animation when revealKey changes", () => {
    const { result, rerender } = renderHook(({ key }) => useFadeReveal(key), {
      initialProps: { key: "first" },
    });

    const firstPendingClass = result.current.className;
    expect(firstPendingClass).toContain("sp-fade-in-a");

    act(() => result.current.onAnimationStart());
    expect(result.current.phase).toBe("revealing");

    rerender({ key: "second" });
    expect(result.current.phase).toBe("pending");
    expect(result.current.className).toContain("sp-fade-in-b");
    expect(result.current.className).not.toBe(firstPendingClass);
  });
});
