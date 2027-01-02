import { act, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { setConnectionCapabilities } from "../queries/capabilities";
import { createMockHostBridge } from "../test/host-bridge";
import { createTestQueryClient, renderWithProviders } from "../test/render";
import { ProjectRuntimeBridges } from "./ProjectRuntimeBridges";

vi.mock("../features/floating-chat", () => ({ FloatingChatManager: () => null }));
vi.mock("../features/floating-content-browser", () => ({ FloatingContentBrowserManager: () => null }));
vi.mock("../features/floating-panels", () => ({
  FloatingPanelsManager: () => null,
}));
vi.mock("../features/browser", () => ({ BrowserManager: () => null }));
vi.mock("../features/agent-trigger/TriggerEventBridge", () => ({
  TriggerEventBridge: () => <div data-testid="trigger-event-bridge" />,
}));
vi.mock("../ui-sdk", () => ({ UiSdkBridge: () => null }));
vi.mock("./PreviewTicketBridge", () => ({ PreviewTicketBridge: () => null }));
vi.mock("../features/content-browser/ContentQueryBridge", () => ({ ContentQueryBridge: () => null }));
vi.mock("../features/project-settings/theme-settings/ThemeQueryBridge", () => ({ ThemeQueryBridge: () => null }));
vi.mock("./ProjectConfigQueryBridge", () => ({ ProjectConfigQueryBridge: () => null }));
vi.mock("./ProjectSyncBridge", () => ({
  ProjectSyncBridge: () => <div data-testid="project-sync-bridge" />,
}));
vi.mock("../features/tabs", () => ({ TabRouteBridge: () => null }));
vi.mock("../features/split-pane", () => ({ SplitRouteBridge: () => null }));

describe("ProjectRuntimeBridges runtime capabilities gating", () => {
  it("mounts TriggerEventBridge only when agent-trigger capability is present", () => {
    const queryClient = createTestQueryClient();
    setConnectionCapabilities(queryClient, {
      app: ["connection.capabilities"],
      projects: [{ projectId: "p1", methods: [] }],
    });

    renderWithProviders(<ProjectRuntimeBridges />, {
      bridge: createMockHostBridge({ surface: "desktop" }),
      queryClient,
    });

    expect(screen.queryByTestId("trigger-event-bridge")).not.toBeInTheDocument();

    act(() => {
      setConnectionCapabilities(queryClient, {
        app: ["connection.capabilities"],
        projects: [{ projectId: "p1", methods: ["triggers.listProject"] }],
      });
    });

    expect(screen.getByTestId("trigger-event-bridge")).toBeInTheDocument();
  });

  it("mounts ProjectSyncBridge only on browser surface when sync.getStatus capability is present", () => {
    const queryClient = createTestQueryClient();
    setConnectionCapabilities(queryClient, {
      app: ["connection.capabilities"],
      projects: [{ projectId: "p1", methods: [] }],
    });

    renderWithProviders(<ProjectRuntimeBridges />, {
      bridge: createMockHostBridge({ surface: "browser" }),
      queryClient,
    });

    expect(screen.queryByTestId("project-sync-bridge")).not.toBeInTheDocument();

    act(() => {
      setConnectionCapabilities(queryClient, {
        app: ["connection.capabilities"],
        projects: [{ projectId: "p1", methods: ["sync.getStatus"] }],
      });
    });

    expect(screen.getByTestId("project-sync-bridge")).toBeInTheDocument();
  });
});
