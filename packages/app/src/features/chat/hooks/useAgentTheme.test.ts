import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useAgentThemeStore } from "../../../stores/agent-theme-store";
import { createMockResourceClient } from "../../../test/rpc";
import { useAgentTheme } from "./useAgentTheme";

describe("useAgentTheme", () => {
  beforeEach(() => {
    useAgentThemeStore.setState({ byProject: {} });
  });

  it("keeps a stable revision across remounts and updates reactively on store bumps", () => {
    const resources = createMockResourceClient({
      getPreviewUrl: (path: string, version?: number) =>
        `http://localhost/preview/${path}?v=${version}`,
    });

    const first = renderHook(() => useAgentTheme(resources, "a1", "writer", "p1"));
    const initialHref = first.result.current;
    first.unmount();

    const second = renderHook(() => useAgentTheme(resources, "a1", "writer", "p1"));
    expect(second.result.current).toBe(initialHref);

    const other = renderHook(() => useAgentTheme(resources, "a2", "coder", "p1"));
    const otherInitial = other.result.current;

    act(() => {
      useAgentThemeStore.getState().bumpAgent("p1", "writer");
    });

    expect(second.result.current).not.toBe(initialHref);
    expect(other.result.current).toBe(otherInitial);
  });
});
