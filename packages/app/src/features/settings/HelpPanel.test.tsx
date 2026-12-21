import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectHostApi, Surface } from "../../lib/host-bridge";
import { useAppStore } from "../../stores/app-store";
import { useAppUiStore } from "../../stores/app-ui-store";
import { useSettingsStore } from "../../stores/settings-store";
import { setConnectionCapabilities } from "../../queries/capabilities";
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

const originalAppState = useAppStore.getState();
const originalUiState = useAppUiStore.getState();
const originalSettingsState = useSettingsStore.getState();

const refreshProjects = vi.fn(async () => {});
const setActiveProject = vi.fn(async () => {});

function renderHelpPanel(
  opts: {
    surface?: Surface;
    withQuickStart?: boolean;
    capabilities?: string[];
  } = {},
) {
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
  const queryClient = createTestQueryClient();
  if (opts.capabilities) {
    setConnectionCapabilities(queryClient, { app: opts.capabilities, projects: [] });
  } else {
    seedFullConnectionCapabilities(queryClient);
  }

  const rendered = renderWithProviders(
    <>
      <HelpPanel />
      <LocationDisplay />
    </>,
    {
      bridge,
      route: "/project/existing",
      queryClient,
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
    projects: new Map([
      [
        "existing",
        {
          id: "existing",
          name: "Existing",
          path: "/existing",
          lastOpened: "2026-12-20T00:00:00.000Z",
        },
      ],
    ]),
    activeProjectId: "existing",
    refreshProjects: refreshProjects as unknown as ReturnType<typeof useAppStore.getState>["refreshProjects"],
    setActiveProject: setActiveProject as unknown as ReturnType<typeof useAppStore.getState>["setActiveProject"],
  });
});

afterEach(() => {
  useAppStore.setState(originalAppState);
  useAppUiStore.setState(originalUiState);
  useSettingsStore.setState(originalSettingsState);
});

describe("HelpPanel", () => {
  it("creates a guide project, closes settings, and navigates without mutating activeProjectId prematurely", async () => {
    const { createQuickStartProject } = renderHelpPanel({ surface: "browser" });
    refreshProjects.mockImplementationOnce(async () => {
      useAppStore.setState({
        projects: new Map([
          [
            "existing",
            {
              id: "existing",
              name: "Existing",
              path: "/existing",
              lastOpened: "2026-12-20T00:00:00.000Z",
            },
          ],
          [
            "p-guide",
            {
              id: "p-guide",
              name: "你好，世界",
              path: "/p-guide",
              lastOpened: "2026-12-20T00:00:00.000Z",
            },
          ],
        ]),
      });
    });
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
      expect(useAppUiStore.getState().settingsModalOpen).toBe(false);
      expect(screen.getByTestId("location")).toHaveTextContent("/project/p-guide");
    });
    expect(setActiveProject).not.toHaveBeenCalled();
  });

  it("shares the in-flight lock across remounts and skips navigation if unmounted mid-flight", async () => {
    const first = renderHelpPanel({ surface: "browser" });
    refreshProjects.mockImplementationOnce(async () => {
      useAppStore.setState({
        projects: new Map([
          [
            "existing",
            {
              id: "existing",
              name: "Existing",
              path: "/existing",
              lastOpened: "2026-12-20T00:00:00.000Z",
            },
          ],
          [
            "p-guide",
            {
              id: "p-guide",
              name: "你好，世界",
              path: "/p-guide",
              lastOpened: "2026-12-20T00:00:00.000Z",
            },
          ],
        ]),
      });
    });
    let release!: (value: { projectId: string }) => void;
    first.createQuickStartProject.mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)),
    );
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "创建引导项目" }));
    first.unmount();

    const second = renderHelpPanel({ surface: "browser" });
    const remountedBtn = screen.getByRole("button", { name: "创建引导项目" });
    expect(remountedBtn).toBeDisabled();

    release({ projectId: "p-guide" });
    await waitFor(() => {
      expect(remountedBtn).not.toBeDisabled();
    });
    expect(second.createQuickStartProject).not.toHaveBeenCalled();
    expect(useAppUiStore.getState().settingsModalOpen).toBe(true);
    expect(screen.getByTestId("location")).toHaveTextContent("/project/existing");
  });

  it("shows an error toast and keeps settings open if creation fails or project is missing after refresh", async () => {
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

    mockToastError.mockClear();
    await user.click(createBtn);
    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith("操作失败，请重试");
      expect(createBtn).not.toBeDisabled();
    });
    expect(useAppUiStore.getState().settingsModalOpen).toBe(true);
    expect(screen.getByTestId("location")).toHaveTextContent("/project/existing");
  });

  it("opens documentation via host bridge from a standard button matching the guide button", async () => {
    const { openExternal } = renderHelpPanel({ surface: "browser" });
    const user = userEvent.setup();

    const docsBtn = screen.getByRole("button", { name: "查看文档" });
    const guideBtn = screen.getByRole("button", { name: "创建引导项目" });
    expect(docsBtn).toHaveAttribute("data-slot", "button");
    expect(guideBtn).toHaveAttribute("data-slot", "button");
    expect(docsBtn.className).toBe(guideBtn.className);

    await user.click(docsBtn);
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openExternal).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\//));
  });

  it("hides the guide project entry on desktop, web, missing bridge method, or missing runtime capability", () => {
    const desktop = renderHelpPanel({ surface: "desktop" });
    expect(screen.getByRole("button", { name: "查看文档" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "创建引导项目" })).not.toBeInTheDocument();
    desktop.unmount();

    const web = renderHelpPanel({ surface: "web" });
    expect(screen.queryByRole("button", { name: "创建引导项目" })).not.toBeInTheDocument();
    web.unmount();

    const noMethod = renderHelpPanel({ surface: "browser", withQuickStart: false });
    expect(screen.queryByRole("button", { name: "创建引导项目" })).not.toBeInTheDocument();
    noMethod.unmount();

    renderHelpPanel({ surface: "browser", capabilities: [] });
    expect(screen.queryByRole("button", { name: "创建引导项目" })).not.toBeInTheDocument();
  });
});
