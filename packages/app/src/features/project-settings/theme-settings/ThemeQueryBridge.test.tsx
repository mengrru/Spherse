import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeQueryBridge } from "./ThemeQueryBridge";
import { THEME_SETTINGS_CSS_PATH } from "../../../queries/theme-settings";
import { selectAgentThemeRevision, useAgentThemeStore } from "../../../stores/agent-theme-store";
import { bumpBusResumedAt, connectMockBus, emitBusEvent, stubMockBusSocket, teardownMockBus } from "../../../test/bus";
import { renderWithProviders } from "../../../test/render";
import { queryClient as globalQueryClient } from "../../../queries/client";
import { projectQueryKeys } from "../../../queries/keys";

vi.mock("../../../lib/rpc/shared", async (importOriginal) =>
  (await import("../../../test/rpc")).mockSharedRpcClient(importOriginal));

beforeEach(() => {
  useAgentThemeStore.setState({ epoch: 0, byProject: {} });
  stubMockBusSocket();
});

afterEach(() => {
  teardownMockBus();
  vi.restoreAllMocks();
});

function renderBridge() {
  renderWithProviders(<ThemeQueryBridge />);
}

function emitFsWatch(path: string) {
  emitBusEvent({
    channel: "fs-watch",
    projectId: "p1",
    type: "change",
    payload: { eventType: "change", path },
  });
}

describe("ThemeQueryBridge", () => {
  it("invalidates the theme-settings cache when fs-watch reports theme.css changed", async () => {
    renderBridge();
    await connectMockBus();
    const invalidate = vi.spyOn(globalQueryClient, "invalidateQueries");
    emitFsWatch(THEME_SETTINGS_CSS_PATH);

    expect(invalidate).toHaveBeenCalledWith({ queryKey: projectQueryKeys.themeSettings("p1") });
  });

  it("ignores fs-watch events for other paths", async () => {
    renderBridge();
    await connectMockBus();
    const invalidate = vi.spyOn(globalQueryClient, "invalidateQueries");
    emitFsWatch("README.md");

    expect(invalidate).not.toHaveBeenCalled();
  });

  it("invalidates after a bus reconnect", async () => {
    renderBridge();
    await connectMockBus();
    const invalidate = vi.spyOn(globalQueryClient, "invalidateQueries");

    bumpBusResumedAt();

    expect(invalidate).toHaveBeenCalledWith({ queryKey: projectQueryKeys.themeSettings("p1") });
  });

  it("debounces agent theme.css fs-watch events and bumps only that agent slug", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderBridge();
      await connectMockBus();
      const beforeWriter = selectAgentThemeRevision(useAgentThemeStore.getState(), "p1", "writer");
      const beforeCoder = selectAgentThemeRevision(useAgentThemeStore.getState(), "p1", "coder");

      emitFsWatch(".spherse/agents/writer/theme.css");
      act(() => vi.advanceTimersByTime(249));
      expect(selectAgentThemeRevision(useAgentThemeStore.getState(), "p1", "writer")).toBe(beforeWriter);

      act(() => vi.advanceTimersByTime(1));
      expect(selectAgentThemeRevision(useAgentThemeStore.getState(), "p1", "writer")).toBeGreaterThan(beforeWriter);
      expect(selectAgentThemeRevision(useAgentThemeStore.getState(), "p1", "coder")).toBe(beforeCoder);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bumps all agent theme revisions for the project after a bus reconnect", async () => {
    renderBridge();
    await connectMockBus();
    const before = selectAgentThemeRevision(useAgentThemeStore.getState(), "p1", "writer");

    bumpBusResumedAt();

    expect(selectAgentThemeRevision(useAgentThemeStore.getState(), "p1", "writer")).toBeGreaterThan(before);
  });
});
