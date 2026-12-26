import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectProvider } from "../context/project-context";
import {
  bumpBusResumedAt,
  connectMockBus,
  emitBusEvent,
  stubMockBusSocket,
  teardownMockBus,
} from "../test/bus";
import { renderWithProviders } from "../test/render";
import { ProjectConfigQueryBridge, PROJECT_CONFIG_PATH } from "./ProjectConfigQueryBridge";

vi.mock("../lib/rpc/shared", async (importOriginal) =>
  (await import("../test/rpc")).mockSharedRpcClient(importOriginal));

const {
  invalidateWelcomePage,
  invalidateCustomSidePanel,
  invalidateFloatingPanels,
} = vi.hoisted(() => ({
  invalidateWelcomePage: vi.fn(),
  invalidateCustomSidePanel: vi.fn(),
  invalidateFloatingPanels: vi.fn(),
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
    stubMockBusSocket();
    invalidateWelcomePage.mockReset();
    invalidateCustomSidePanel.mockReset();
    invalidateFloatingPanels.mockReset();
  });

  afterEach(() => {
    teardownMockBus();
  });

  async function renderBridge() {
    await connectMockBus();
    const view = renderWithProviders(
      <ProjectProvider projectId="p1" projectRoot="/tmp/p1">
        <ProjectConfigQueryBridge />
      </ProjectProvider>,
    );
    return view;
  }

  it("invalidates welcomePage, customSidePanel, and floatingPanels on .spherse/project.yaml change", async () => {
    const view = await renderBridge();

    emitBusEvent({
      channel: "fs-watch",
      projectId: "p1",
      type: "changed",
      payload: { path: PROJECT_CONFIG_PATH },
    });

    expect(invalidateWelcomePage).toHaveBeenCalledWith("p1");
    expect(invalidateCustomSidePanel).toHaveBeenCalledWith("p1");
    expect(invalidateFloatingPanels).toHaveBeenCalledWith("p1");
    view.unmount();
  });

  it("normalizes backslashes, ignores unrelated paths, and isolates other projects", async () => {
    const view = await renderBridge();

    emitBusEvent({
      channel: "fs-watch",
      projectId: "p1",
      type: "changed",
      payload: { path: "docs/readme.md" },
    });
    emitBusEvent({
      channel: "fs-watch",
      projectId: "p2",
      type: "changed",
      payload: { path: PROJECT_CONFIG_PATH },
    });
    expect(invalidateWelcomePage).not.toHaveBeenCalled();

    emitBusEvent({
      channel: "fs-watch",
      projectId: "p1",
      type: "changed",
      payload: { path: ".spherse\\project.yaml" },
    });
    expect(invalidateWelcomePage).toHaveBeenCalledWith("p1");
    expect(invalidateCustomSidePanel).toHaveBeenCalledWith("p1");
    expect(invalidateFloatingPanels).toHaveBeenCalledWith("p1");
    view.unmount();
  });

  it("invalidates all project config queries on bus reconnect", async () => {
    const view = await renderBridge();

    bumpBusResumedAt();

    expect(invalidateWelcomePage).toHaveBeenCalledWith("p1");
    expect(invalidateCustomSidePanel).toHaveBeenCalledWith("p1");
    expect(invalidateFloatingPanels).toHaveBeenCalledWith("p1");
    view.unmount();
  });
});
