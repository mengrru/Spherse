import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectProvider } from "../context/project-context";
import { renderWithProviders } from "../test/render";
import { ProjectConfigQueryBridge, PROJECT_CONFIG_PATH } from "./ProjectConfigQueryBridge";

const {
  busListeners,
  resyncCallbacks,
  invalidateWelcomePage,
  invalidateCustomSidePanel,
  invalidateFloatingPanels,
} = vi.hoisted(() => ({
  busListeners: [] as Array<(type: string, payload: unknown) => void>,
  resyncCallbacks: [] as Array<() => void>,
  invalidateWelcomePage: vi.fn(),
  invalidateCustomSidePanel: vi.fn(),
  invalidateFloatingPanels: vi.fn(),
}));

vi.mock("../hooks/useBusSubscription", () => ({
  useBusSubscription: (
    _projectId: string | null,
    _channel: string,
    listener: (type: string, payload: unknown) => void,
  ) => {
    busListeners.push(listener);
  },
}));

vi.mock("../hooks/useReconnectedSync", () => ({
  useReconnectedSync: (cb: () => void) => {
    resyncCallbacks.push(cb);
  },
}));

vi.mock("../queries/welcome-page", () => ({
  invalidateWelcomePage: (...args: unknown[]) => invalidateWelcomePage(...args),
}));

vi.mock("../queries/custom-side-panel", () => ({
  invalidateCustomSidePanel: (...args: unknown[]) => invalidateCustomSidePanel(...args),
}));

vi.mock("../queries/floating-panels", () => ({
  invalidateFloatingPanels: (...args: unknown[]) => invalidateFloatingPanels(...args),
}));

describe("ProjectConfigQueryBridge", () => {
  beforeEach(() => {
    busListeners.length = 0;
    resyncCallbacks.length = 0;
    invalidateWelcomePage.mockReset();
    invalidateCustomSidePanel.mockReset();
    invalidateFloatingPanels.mockReset();
  });

  function renderBridge() {
    renderWithProviders(
      <ProjectProvider projectId="p1" projectRoot="/tmp/p1">
        <ProjectConfigQueryBridge />
      </ProjectProvider>,
    );
  }

  it("invalidates welcomePage, customSidePanel, and floatingPanels on .spherse/project.yaml change", () => {
    renderBridge();

    busListeners[0]("changed", { path: PROJECT_CONFIG_PATH });

    expect(invalidateWelcomePage).toHaveBeenCalledWith("p1");
    expect(invalidateCustomSidePanel).toHaveBeenCalledWith("p1");
    expect(invalidateFloatingPanels).toHaveBeenCalledWith("p1");
  });

  it("normalizes backslashes and ignores unrelated file changes", () => {
    renderBridge();

    busListeners[0]("changed", { path: "docs/readme.md" });
    expect(invalidateWelcomePage).not.toHaveBeenCalled();

    busListeners[0]("changed", { path: ".spherse\\project.yaml" });
    expect(invalidateWelcomePage).toHaveBeenCalledWith("p1");
    expect(invalidateCustomSidePanel).toHaveBeenCalledWith("p1");
    expect(invalidateFloatingPanels).toHaveBeenCalledWith("p1");
  });

  it("invalidates all project config queries on bus reconnect", () => {
    renderBridge();

    resyncCallbacks[0]();

    expect(invalidateWelcomePage).toHaveBeenCalledWith("p1");
    expect(invalidateCustomSidePanel).toHaveBeenCalledWith("p1");
    expect(invalidateFloatingPanels).toHaveBeenCalledWith("p1");
  });
});
