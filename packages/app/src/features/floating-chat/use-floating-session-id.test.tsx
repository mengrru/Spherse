import { createElement, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostBridgeProvider } from "../../context/host-bridge-context";
import { createMockHostBridge } from "../../test/host-bridge";
import { stubMatchMedia, type MatchMediaController } from "../../test/match-media";
import { useFloatingChatStore } from "./store";
import { useFloatingSessionId } from "./use-floating-session-id";

describe("useFloatingSessionId", () => {
  let media: MatchMediaController | null = null;

  beforeEach(() => {
    useFloatingChatStore.setState({
      byProject: {
        p1: {
          sessionId: "s1",
          position: { x: 0, y: 0 },
          size: { width: 400, height: 500 },
        },
      },
    });
  });

  afterEach(() => {
    media?.restore();
    media = null;
    useFloatingChatStore.setState({ byProject: {} });
  });

  it("returns the floating session id on wide viewports and null on narrow viewports", () => {
    media = stubMatchMedia({ "(max-width: 767px)": false });
    const bridge = createMockHostBridge({ surface: "desktop" });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(HostBridgeProvider, { bridge, children });

    const { result } = renderHook(() => useFloatingSessionId("p1"), { wrapper });
    expect(result.current).toBe("s1");

    act(() => {
      media!.setViewport("narrow");
    });
    expect(result.current).toBeNull();

    act(() => {
      media!.setViewport("wide");
    });
    expect(result.current).toBe("s1");
  });
});
