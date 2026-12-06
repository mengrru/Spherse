import { createElement, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HostBridgeProvider } from "../../context/host-bridge-context";
import { createMockHostBridge } from "../../test/host-bridge";
import { stubMatchMedia, type MatchMediaController } from "../../test/match-media";
import { useFloatingContentBrowserStore } from "./store";
import { useFloatedFilePaths } from "./use-floated-file-paths";

describe("useFloatedFilePaths", () => {
  let media: MatchMediaController | null = null;

  afterEach(() => {
    media?.restore();
    media = null;
    useFloatingContentBrowserStore.setState({ byProject: {} });
  });

  it("returns floated paths on wide viewport and empty set on narrow viewport", () => {
    media = stubMatchMedia({ "(max-width: 767px)": false });
    useFloatingContentBrowserStore.getState().openFloat("p1", "notes/a.md");
    const bridge = createMockHostBridge({ surface: "desktop" });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(HostBridgeProvider, { bridge, children });

    const { result } = renderHook(() => useFloatedFilePaths("p1"), { wrapper });
    expect(result.current.has("notes/a.md")).toBe(true);

    act(() => {
      media!.setViewport("narrow");
    });
    expect(result.current.size).toBe(0);

    act(() => {
      media!.setViewport("wide");
    });
    expect(result.current.has("notes/a.md")).toBe(true);
  });
});
