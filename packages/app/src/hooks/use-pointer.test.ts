import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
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
});
