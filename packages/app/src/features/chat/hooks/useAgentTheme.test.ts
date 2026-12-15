import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { ApiClient } from "../../../lib/api";
import { useAgentThemeStore } from "../../../stores/agent-theme-store";
import { useAgentTheme } from "./useAgentTheme";

describe("useAgentTheme", () => {
  beforeEach(() => {
    useAgentThemeStore.setState({ byProject: {} });
  });

  it("keeps a stable revision across remounts and updates reactively on store bumps", () => {
    const client = {
      getPreviewUrl: (path: string, version?: number) =>
        `http://localhost/preview/${path}?v=${version}`,
    } as unknown as ApiClient;

    const first = renderHook(() => useAgentTheme(client, "a1", "writer", "p1"));
    const initialHref = first.result.current;
    first.unmount();

    const second = renderHook(() => useAgentTheme(client, "a1", "writer", "p1"));
    expect(second.result.current).toBe(initialHref);

    const other = renderHook(() => useAgentTheme(client, "a2", "coder", "p1"));
    const otherInitial = other.result.current;

    act(() => {
      useAgentThemeStore.getState().bumpAgent("p1", "writer");
    });

    expect(second.result.current).not.toBe(initialHref);
    expect(other.result.current).toBe(otherInitial);
  });
});
