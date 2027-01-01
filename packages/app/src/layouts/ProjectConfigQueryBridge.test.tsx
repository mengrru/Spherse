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
  invalidateBasicInfo,
  fetchAndSyncBasicInfo,
  invalidateWelcomePage,
  invalidateCustomSidePanel,
  invalidateFloatingPanels,
  rpcHolder,
} = vi.hoisted(() => ({
  invalidateBasicInfo: vi.fn(),
  fetchAndSyncBasicInfo: vi.fn(async (..._args: unknown[]) => ({ ok: true, name: "Synced" })),
  invalidateWelcomePage: vi.fn(),
  invalidateCustomSidePanel: vi.fn(),
  invalidateFloatingPanels: vi.fn(),
  rpcHolder: { current: { call: vi.fn() } as { call: ReturnType<typeof vi.fn> } | null },
}));

vi.mock("../lib/use-connection", () => ({
  useProjectRpc: () => rpcHolder.current,
}));

vi.mock("../queries/basic-info", () => ({
  invalidateBasicInfo: (...args: unknown[]) => invalidateBasicInfo(...args),
  fetchAndSyncBasicInfo: (...args: unknown[]) => fetchAndSyncBasicInfo(...args),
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
    rpcHolder.current = { call: vi.fn() };
    invalidateBasicInfo.mockReset();
    fetchAndSyncBasicInfo.mockReset();
    fetchAndSyncBasicInfo.mockResolvedValue({ ok: true, name: "Synced" });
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

  it("syncs basicInfo on mount and on .spherse/project.yaml change without redundant invalidation when rpc is ready", async () => {
    const view = await renderBridge();
    expect(fetchAndSyncBasicInfo).toHaveBeenCalledWith("p1", rpcHolder.current);
    fetchAndSyncBasicInfo.mockClear();

    emitBusEvent({
      channel: "fs-watch",
      projectId: "p1",
      type: "changed",
      payload: { path: PROJECT_CONFIG_PATH },
    });

    expect(invalidateBasicInfo).not.toHaveBeenCalled();
    expect(fetchAndSyncBasicInfo).toHaveBeenCalledWith("p1", rpcHolder.current);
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

  it("invalidates all project config queries on bus reconnect and falls back to invalidateBasicInfo when rpc is null", async () => {
    const view = await renderBridge();
    fetchAndSyncBasicInfo.mockClear();

    bumpBusResumedAt();

    expect(invalidateBasicInfo).not.toHaveBeenCalled();
    expect(fetchAndSyncBasicInfo).toHaveBeenCalledWith("p1", rpcHolder.current);
    expect(invalidateWelcomePage).toHaveBeenCalledWith("p1");
    expect(invalidateCustomSidePanel).toHaveBeenCalledWith("p1");
    expect(invalidateFloatingPanels).toHaveBeenCalledWith("p1");
    view.unmount();

    rpcHolder.current = null;
    fetchAndSyncBasicInfo.mockClear();
    const viewWithoutRpc = await renderBridge();
    emitBusEvent({
      channel: "fs-watch",
      projectId: "p1",
      type: "changed",
      payload: { path: PROJECT_CONFIG_PATH },
    });
    expect(invalidateBasicInfo).toHaveBeenCalledWith("p1");
    expect(fetchAndSyncBasicInfo).not.toHaveBeenCalled();
    viewWithoutRpc.unmount();
  });
});
