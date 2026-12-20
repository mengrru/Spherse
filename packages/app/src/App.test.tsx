import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { HostBridgeProvider } from "./context/host-bridge-context";
import { createMockHostBridge } from "./test/host-bridge";
import { createTestQueryClient } from "./test/render";
import { useAppStore } from "./stores/app-store";
import { useBusStore } from "./stores/bus-store";
import { useSettingsStore } from "./stores/settings-store";
import { App } from "./App";

const connectMock = vi.hoisted(() => vi.fn(async () => {}));
const reconnectMock = vi.hoisted(() => vi.fn(async () => {}));
const preloadRouteForPathMock = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("./route-preload", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./route-preload")>();
  return {
    ...actual,
    preloadRouteForPath: preloadRouteForPathMock,
  };
});

vi.mock("sonner", () => ({
  Toaster: () => null,
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("./lib/rpc/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/rpc/shared")>();
  return {
    ...actual,
    getSharedRpcClient: vi.fn(() => ({
      connect: connectMock,
      reconnect: reconnectMock,
      call: vi.fn(async () => ({ app: [], projects: [] })),
      onEvent: vi.fn(() => () => {}),
      onClosed: vi.fn(() => () => {}),
      onReopen: vi.fn(() => () => {}),
      subscribe: vi.fn(async () => {}),
      unsubscribe: vi.fn(),
      probe: vi.fn(),
      getCloseInfo: vi.fn(() => null),
      dispose: vi.fn(),
    })),
  };
});

describe("App startup runtime recovery", () => {
  const origHash = window.location.hash;

  beforeEach(() => {
    vi.clearAllMocks();
    connectMock.mockResolvedValue(undefined);
    reconnectMock.mockResolvedValue(undefined);
    preloadRouteForPathMock.mockResolvedValue(undefined);
    window.location.hash = "#/project/p1";
    useAppStore.setState({
      connection: { baseUrl: "", accessToken: null },
      projects: new Map(),
      activeProjectId: null,
      initializing: true,
      restoreError: null,
    });
    useBusStore.setState({ status: "idle", resumedAt: null });
    useSettingsStore.setState({ locale: "zh-CN", loaded: true });
  });

  afterEach(() => {
    window.location.hash = origHash;
    useBusStore.getState().teardown();
  });

  function renderAppWithBridge(bridge: ReturnType<typeof createMockHostBridge>) {
    const queryClient = createTestQueryClient();
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <App />,
          children: [
            { index: true, element: <div>Onboarding Route</div> },
            { path: "project/:projectId", element: <div>Project Route</div> },
          ],
        },
      ],
      { initialEntries: ["/project/p1"] },
    );

    const view = render(
      <QueryClientProvider client={queryClient}>
        <HostBridgeProvider bridge={bridge}>
          <RouterProvider router={router} />
        </HostBridgeProvider>
      </QueryClientProvider>,
    );
    return { view, router };
  }

  it("renders StartupRecoveryView on browser runtime boot timeout without toast or redirect to onboarding, and recovers on retry", async () => {
    let shouldFail = true;
    const restoreProjects = vi.fn(async () => {
      if (shouldFail) {
        throw new Error("spherse runtime worker boot timeout");
      }
      return [
        {
          id: "p1",
          path: "/projects/p1",
          name: "World 1",
          lastOpened: "2026-12-21T00:00:00.000Z",
        },
      ];
    });
    const bridge = createMockHostBridge({
      surface: "browser",
      startup: {
        redirectMissingProjectToIndex: true,
        restoreFailureNotice: "runtime-recovery",
      },
      project: {
        openMode: "create-name",
        selectDirectory: vi.fn(async () => null),
        selectSkillZip: vi.fn(async () => null),
        openProject: vi.fn(async () => ({ projectId: "p1" })),
        restoreProjects,
        addOpenProject: vi.fn(async () => {}),
        closeProject: vi.fn(async () => {}),
        openProjectFolder: vi.fn(async () => {}),
        openFileExternal: vi.fn(async () => {}),
        setLastActiveProject: vi.fn(async () => {}),
        getLastActiveProject: vi.fn(async () => "p1"),
      },
    });

    const user = userEvent.setup();
    const { router } = renderAppWithBridge(bridge);

    expect(await screen.findByText("本地运行环境启动超时")).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
    expect(router.state.location.pathname).toBe("/project/p1");
    expect(screen.queryByText("Onboarding Route")).not.toBeInTheDocument();

    shouldFail = false;
    await user.click(screen.getByRole("button", { name: "重试" }));

    await waitFor(() => {
      expect(screen.getByText("Project Route")).toBeInTheDocument();
    });
    expect(reconnectMock).toHaveBeenCalledTimes(1);
    expect(router.state.location.pathname).toBe("/project/p1");
    expect(useAppStore.getState().restoreError).toBeNull();
  });

  it("auto-recovers from StartupRecoveryView when bus reconnects in the background", async () => {
    let shouldFail = true;
    const bridge = createMockHostBridge({
      surface: "browser",
      startup: {
        redirectMissingProjectToIndex: true,
        restoreFailureNotice: "runtime-recovery",
      },
      project: {
        openMode: "create-name",
        selectDirectory: vi.fn(async () => null),
        selectSkillZip: vi.fn(async () => null),
        openProject: vi.fn(async () => ({ projectId: "p1" })),
        restoreProjects: vi.fn(async () => {
          if (shouldFail) throw new Error("worker init failed");
          return [
            {
              id: "p1",
              path: "/projects/p1",
              name: "World 1",
              lastOpened: "2026-12-21T00:00:00.000Z",
            },
          ];
        }),
        addOpenProject: vi.fn(async () => {}),
        closeProject: vi.fn(async () => {}),
        openProjectFolder: vi.fn(async () => {}),
        openFileExternal: vi.fn(async () => {}),
        setLastActiveProject: vi.fn(async () => {}),
        getLastActiveProject: vi.fn(async () => "p1"),
      },
    });

    renderAppWithBridge(bridge);
    expect(await screen.findByText("本地运行环境启动失败")).toBeInTheDocument();

    shouldFail = false;
    act(() => {
      useBusStore.setState({ status: "open", resumedAt: Date.now() + 100 });
    });

    await waitFor(() => {
      expect(screen.getByText("Project Route")).toBeInTheDocument();
    });
    expect(reconnectMock).not.toHaveBeenCalled();
  });

  it("does not spawn a second restore when reconnect fails on retry, keeps reload enabled, and suppresses overlapping bus resync", async () => {
    const restoreProjects = vi.fn(async () => {
      throw new Error("spherse runtime worker boot timeout");
    });
    const bridge = createMockHostBridge({
      surface: "browser",
      startup: {
        redirectMissingProjectToIndex: true,
        restoreFailureNotice: "runtime-recovery",
      },
      project: {
        openMode: "create-name",
        selectDirectory: vi.fn(async () => null),
        selectSkillZip: vi.fn(async () => null),
        openProject: vi.fn(async () => ({ projectId: "p1" })),
        restoreProjects,
        addOpenProject: vi.fn(async () => {}),
        closeProject: vi.fn(async () => {}),
        openProjectFolder: vi.fn(async () => {}),
        openFileExternal: vi.fn(async () => {}),
        setLastActiveProject: vi.fn(async () => {}),
        getLastActiveProject: vi.fn(async () => "p1"),
      },
    });

    connectMock.mockRejectedValueOnce(new Error("spherse runtime worker boot timeout"));
    let rejectReconnect!: (err: Error) => void;
    reconnectMock.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectReconnect = reject;
        }),
    );

    const user = userEvent.setup();
    renderAppWithBridge(bridge);
    expect(await screen.findByText("本地运行环境启动超时")).toBeInTheDocument();
    expect(restoreProjects).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(screen.getByRole("button", { name: "正在重试…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "刷新页面" })).toBeEnabled();
    expect(screen.queryByText("加载中...")).not.toBeInTheDocument();

    act(() => {
      useBusStore.setState({ status: "open", resumedAt: Date.now() + 200 });
    });
    expect(restoreProjects).toHaveBeenCalledTimes(1);

    act(() => {
      rejectReconnect(new Error("spherse runtime worker init failed: OPFS locked"));
    });

    expect(await screen.findByText("本地运行环境启动失败")).toBeInTheDocument();
    expect(restoreProjects).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "重试" })).toBeEnabled();
  });

  it("navigates directly from root to restored project without ever mounting OnboardingPage", async () => {
    window.location.hash = "#/";
    let onboardingMounts = 0;
    function CountingOnboarding() {
      onboardingMounts += 1;
      return <div>Onboarding Route</div>;
    }

    const bridge = createMockHostBridge({
      surface: "browser",
      startup: {
        redirectMissingProjectToIndex: true,
        restoreFailureNotice: "runtime-recovery",
      },
      project: {
        openMode: "create-name",
        selectDirectory: vi.fn(async () => null),
        selectSkillZip: vi.fn(async () => null),
        openProject: vi.fn(async () => ({ projectId: "p1" })),
        restoreProjects: vi.fn(async () => [
          {
            id: "p1",
            path: "/projects/p1",
            name: "World 1",
            lastOpened: "2026-12-21T00:00:00.000Z",
          },
        ]),
        addOpenProject: vi.fn(async () => {}),
        closeProject: vi.fn(async () => {}),
        openProjectFolder: vi.fn(async () => {}),
        openFileExternal: vi.fn(async () => {}),
        setLastActiveProject: vi.fn(async () => {}),
        getLastActiveProject: vi.fn(async () => "p1"),
      },
    });

    const queryClient = createTestQueryClient();
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <App />,
          children: [
            { index: true, element: <CountingOnboarding /> },
            { path: "project/:projectId", element: <div>Project Route</div> },
          ],
        },
      ],
      { initialEntries: ["/"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <HostBridgeProvider bridge={bridge}>
          <RouterProvider router={router} />
        </HostBridgeProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Project Route")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/project/p1");
    expect(preloadRouteForPathMock).toHaveBeenCalledWith("/project/p1");
    expect(onboardingMounts).toBe(0);
  });

  it("renders OnboardingPage normally when no projects are restored on root", async () => {
    window.location.hash = "#/";
    const bridge = createMockHostBridge({
      surface: "browser",
      startup: {
        redirectMissingProjectToIndex: true,
        restoreFailureNotice: "runtime-recovery",
      },
      project: {
        openMode: "create-name",
        selectDirectory: vi.fn(async () => null),
        selectSkillZip: vi.fn(async () => null),
        openProject: vi.fn(async () => ({ projectId: "p1" })),
        restoreProjects: vi.fn(async () => []),
        addOpenProject: vi.fn(async () => {}),
        closeProject: vi.fn(async () => {}),
        openProjectFolder: vi.fn(async () => {}),
        openFileExternal: vi.fn(async () => {}),
        setLastActiveProject: vi.fn(async () => {}),
        getLastActiveProject: vi.fn(async () => null),
      },
    });

    const queryClient = createTestQueryClient();
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <App />,
          children: [
            { index: true, element: <div>Onboarding Route</div> },
            { path: "project/:projectId", element: <div>Project Route</div> },
          ],
        },
      ],
      { initialEntries: ["/"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <HostBridgeProvider bridge={bridge}>
          <RouterProvider router={router} />
        </HostBridgeProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Onboarding Route")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");
  });

  it("redirects missing project route to index before mounting the project route", async () => {
    window.location.hash = "#/project/gone";
    let projectMounts = 0;
    function CountingProject() {
      projectMounts += 1;
      return <div>Project Route</div>;
    }

    const bridge = createMockHostBridge({
      surface: "browser",
      startup: {
        redirectMissingProjectToIndex: true,
        restoreFailureNotice: "runtime-recovery",
      },
      project: {
        openMode: "create-name",
        selectDirectory: vi.fn(async () => null),
        selectSkillZip: vi.fn(async () => null),
        openProject: vi.fn(async () => ({ projectId: "p1" })),
        restoreProjects: vi.fn(async () => []),
        addOpenProject: vi.fn(async () => {}),
        closeProject: vi.fn(async () => {}),
        openProjectFolder: vi.fn(async () => {}),
        openFileExternal: vi.fn(async () => {}),
        setLastActiveProject: vi.fn(async () => {}),
        getLastActiveProject: vi.fn(async () => null),
      },
    });

    const queryClient = createTestQueryClient();
    const router = createMemoryRouter(
      [
        {
          path: "/",
          element: <App />,
          children: [
            { index: true, element: <div>Onboarding Route</div> },
            { path: "project/:projectId", element: <CountingProject /> },
          ],
        },
      ],
      { initialEntries: ["/project/gone"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <HostBridgeProvider bridge={bridge}>
          <RouterProvider router={router} />
        </HostBridgeProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Onboarding Route")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");
    expect(projectMounts).toBe(0);
  });
});
