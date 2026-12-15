import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDelayedLoading } from "./use-delayed-loading";

describe("useDelayedLoading", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("stays false for fast loads that finish before the delay", () => {
    const { result, rerender } = renderHook(({ loading }) => useDelayedLoading(loading, 150), {
      initialProps: { loading: true },
    });

    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(100));
    expect(result.current).toBe(false);

    rerender({ loading: false });
    act(() => vi.advanceTimersByTime(200));
    expect(result.current).toBe(false);
  });

  it("turns true once loading persists past the delay", () => {
    const { result } = renderHook(({ loading }) => useDelayedLoading(loading, 150), {
      initialProps: { loading: true },
    });

    act(() => vi.advanceTimersByTime(149));
    expect(result.current).toBe(false);

    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe(true);
  });

  it("resets cleanly and waits the full delay on subsequent loading cycles", () => {
    const { result, rerender } = renderHook(({ loading }) => useDelayedLoading(loading, 150), {
      initialProps: { loading: true },
    });

    act(() => vi.advanceTimersByTime(150));
    expect(result.current).toBe(true);

    rerender({ loading: false });
    expect(result.current).toBe(false);

    rerender({ loading: true });
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(149));
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe(true);
  });

  it("clears its timer on unmount", () => {
    const before = vi.getTimerCount();
    const { unmount } = renderHook(() => useDelayedLoading(true, 150));
    expect(vi.getTimerCount()).toBe(before + 1);
    unmount();
    expect(vi.getTimerCount()).toBe(before);
  });
});
