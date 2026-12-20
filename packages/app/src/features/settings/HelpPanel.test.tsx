import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectHostApi, Surface } from "../../lib/host-bridge";
import { useAppStore } from "../../stores/app-store";
import { useAppUiStore } from "../../stores/app-ui-store";
import { useSettingsStore } from "../../stores/settings-store";
import { seedFullConnectionCapabilities } from "../../test/capabilities";
import { createMockHostBridge } from "../../test/host-bridge";
import { createTestQueryClient, renderWithProviders } from "../../test/render";
import { HelpPanel } from "./HelpPanel";

const mockToastError = vi.fn();

vi.mock("sonner", () => ({
  toast: {
    error: (...args: unknown[]) => mockToastError(...args),
  },
}));

function LocationDisplay() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

const refreshProjects = vi.fn(async () => {});
const setActiveProject = vi.fn(async () => {});

function renderHelpPanel(opts: { surface?: Surface; withQuickStart?: boolean } = {}) {
  const surface = opts.surface ?? "browser";
  const withQuickStart = opts.withQuickStart ?? surface === "browser";
  const createQuickStartProject = vi.fn(
    async (_opts: { name: string; locale: string }) => ({ projectId: "p-guide" }),
  );
  const openExternal = vi.fn(async () => {});
  const project: ProjectHostApi | undefined =
    surface === "browser"
      ? {
          openMode: "create-name",
          selectDirectory: vi.fn(async () => null),
          selectSkillZip: vi.fn(async () => null),
          openProject: vi.fn(async (name: string) => ({ projectId: `p-${name}` })),
          ...(withQuickStart ? { createQuickStartProject } : {}),
          restoreProjects: vi.fn(async () => []),
          addOpenProject: vi.fn(async () => {}),
          closeProject: vi.fn(async () => {}),
          openProjectFolder: vi.fn(async () => {}),
          openFileExternal: vi.fn(async () => {}),
          setLastActiveProject: vi.fn(async () => {}),
          getLastActiveProject: vi.fn(async () => null),
        }
      : undefined;

  const bridge = createMockHostBridge({ surface, openExternal, project });

  const rendered = renderWithProviders(
    <>
      <HelpPanel />
      <LocationDisplay />
    </>,
    {
      bridge,
      route: "/project/existing",
      queryClient: seedFullConnectionCapabilities(createTestQueryClient()),
    },
  );

  return { ...rendered, bridge, createQuickStartProject, openExternal };
}

beforeEach(() => {
  mockToastError.mockReset();
  refreshProjects.mockReset();
  setActiveProject.mockReset();
  useSettingsStore.setState({ locale: "zh-CN" });
  useAppUiStore.setState({ settingsModalOpen: true, settingsModalTab: "help" });
  useAppStore.setState({
    refreshProjects: refreshProjects as unknown as ReturnType<typeof useAppStore.getState>["refreshProjects"],
    setActiveProject: setActiveProject as unknown as ReturnType<typeof useAppStore.getState>["setActiveProject"],
  });
});

describe("HelpPanel", () => {
  it("shows the guide project entry on browser surface, closes settings, and navigates on success", async () => {
    const { createQuickStartProject } = renderHelpPanel({ surface: "browser" });
    let release!: (value: { projectId: string }) => void;
    createQuickStartProject.mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)),
    );
    const user = userEvent.setup();

    const createBtn = screen.getByRole("button", { name: "创建引导项目" });
    await user.click(createBtn);
    expect(createBtn).toBeDisabled();
    await user.click(createBtn);
    expect(createQuickStartProject).toHaveBeenCalledTimes(1);
    expect(createQuickStartProject).toHaveBeenCalledWith({
      name: "你好，世界",
      locale: "zh-CN",
    });

    release({ projectId: "p-guide" });
    await waitFor(() => {
      expect(refreshProjects).toHaveBeenCalledTimes(1);
      expect(setActiveProject).toHaveBeenCalledWith(expect.anything(), "p-guide");
      expect(useAppUiStore.getState().settingsModalOpen).toBe(false);
      expect(screen.getByTestId("location")).toHaveTextContent("/project/p-guide");
    });
  });

  it("shows an error toast and keeps settings open if guide project creation fails", async () => {
    const { createQuickStartProject } = renderHelpPanel({ surface: "browser" });
    createQuickStartProject.mockRejectedValueOnce(new Error("boom"));
    const user = userEvent.setup();

    const createBtn = screen.getByRole("button", { name: "创建引导项目" });
    await user.click(createBtn);

    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith("操作失败，请重试");
      expect(createBtn).not.toBeDisabled();
    });
    expect(useAppUiStore.getState().settingsModalOpen).toBe(true);
    expect(screen.getByTestId("location")).toHaveTextContent("/project/existing");
  });

  it("hides the guide project entry on desktop surface and when browser capability is absent", () => {
    const { unmount } = renderHelpPanel({ surface: "desktop" });
    expect(screen.getByRole("link", { name: "查看文档" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "创建引导项目" })).not.toBeInTheDocument();
    unmount();

    renderHelpPanel({ surface: "browser", withQuickStart: false });
    expect(screen.queryByRole("button", { name: "创建引导项目" })).not.toBeInTheDocument();
  });
});
