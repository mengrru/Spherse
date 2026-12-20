import type { ReactNode } from "react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider, type RouteObject } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import type { HostBridge, RestoredProject } from "./lib/host-bridge";
import { HostBridgeProvider } from "./context/host-bridge-context";
import { createMockHostBridge } from "./test/host-bridge";
import { createTestQueryClient } from "./test/render";
import { useAppStore } from "./stores/app-store";
import { useBusStore } from "./stores/bus-store";
import { useSettingsStore } from "./stores/settings-store";
import { App } from "./App";

const connectMock = vi.hoisted(() => vi.fn(async () => {}));
const reconnectMock = vi.hoisted(() => vi.fn(async () => {}));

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

const SAMPLE_PROJECT: RestoredProject = {
  id: "p1",
  path: "/projects/p1",
  name: "World 1",
  lastOpened: "2026-12-21T00:00:00.000Z",
};

function makeBridge(options: {
  surface?: HostBridge["surface"];
  baseUrl?: string;
  startup?: HostBridge["startup"];
  restoreProjects?: () => Promise<RestoredProject[]>;
  lastActiveProject?: string | null;
} = {}) {
  const surface = options.surface ?? "browser";
  const restoreProjects = vi.fn(options.restoreProjects ?? (async () => [SAMPLE_PROJECT]));
  const bridge = createMockHostBridge({
    surface,
    ...(options.baseUrl !== undefined ? { getServerBaseUrl: vi.fn(async () => options.baseUrl!) } : {}),
    startup:
      options.startup ??
      (surface === "browser"
        ? { redirectMissingProjectToIndex: true, restoreFailureNotice: "runtime-recovery" }
        : undefined),
    project: {
      openMode: surface === "browser" ? "create-name" : "directory",
      selectDirectory: vi.fn(async () => null),
      selectSkillZip: vi.fn(async () => null),
      openProject: vi.fn(async () => ({ projectId: "p1" })),
      restoreProjects,
      addOpenProject: vi.fn(async () => {}),
      closeProject: vi.fn(async () => {}),
      openProjectFolder: vi.fn(async () => {}),
      openFileExternal: vi.fn(async () => {}),
      setLastActiveProject: vi.fn(async () => {}),
      getLastActiveProject: vi.fn(async () => options.lastActiveProject ?? "p1"),
    },
  });
  return { bridge, restoreProjects };
}

function renderAppRoute(
  bridge: HostBridge,
  options: {
    initialEntry?: string;
    indexElement?: ReactNode;
    projectElement?: ReactNode;
    projectChildren?: RouteObject[];
  } = {},
) {
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: <App />,
        children: [
          { index: true, element: options.indexElement ?? <div>Onboarding Route</div> },
          options.projectChildren
            ? { path: "project/:projectId", children: options.projectChildren }
            : { path: "project/:projectId", element: options.projectElement ?? <div>Project Route</div> },
        ],
      },
    ],
    { initialEntries: [options.initialEntry ?? "/project/p1"] },
  );

  const view = render(
    <QueryClientProvider client={createTestQueryClient()}>
      <HostBridgeProvider bridge={bridge}>
        <RouterProvider router={router} />
      </HostBridgeProvider>
    </QueryClientProvider>,
  );
  return { view, router };
}

describe("App startup runtime recovery and auto-navigation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    connectMock.mockResolvedValue(undefined);
    reconnectMock.mockResolvedValue(undefined);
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
    localStorage.removeItem("spherse:last-route:p1");
    useBusStore.getState().teardown();
  });

  it("renders StartupRecoveryView on browser runtime boot timeout without toast or redirect to onboarding, and recovers on retry", async () => {
    let shouldFail = true;
    const { bridge } = makeBridge({
      restoreProjects: async () => {
        if (shouldFail) throw new Error("spherse runtime worker boot timeout");
        return [SAMPLE_PROJECT];
      },
    });

    const user = userEvent.setup();
    const { router } = renderAppRoute(bridge, { initialEntry: "/project/p1" });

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
    const { bridge } = makeBridge({
      restoreProjects: async () => {
        if (shouldFail) throw new Error("worker init failed");
        return [SAMPLE_PROJECT];
      },
    });

    renderAppRoute(bridge, { initialEntry: "/project/p1" });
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
    connectMock.mockRejectedValueOnce(new Error("spherse runtime worker boot timeout"));
    let rejectReconnect!: (err: Error) => void;
    reconnectMock.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectReconnect = reject;
        }),
    );

    const { bridge, restoreProjects } = makeBridge({
      restoreProjects: async () => {
        throw new Error("spherse runtime worker boot timeout");
      },
    });

    const user = userEvent.setup();
    renderAppRoute(bridge, { initialEntry: "/project/p1" });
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

  it("navigates directly from root to restored project (including query lastRoute) without mounting OnboardingPage", async () => {
    localStorage.setItem("spherse:last-route:p1", "/content?path=notes%2Fa.md");
    let onboardingMounts = 0;
    function CountingOnboarding() {
      onboardingMounts += 1;
      return <div>Onboarding Route</div>;
    }

    const { bridge } = makeBridge({ surface: "desktop" });
    const { router } = renderAppRoute(bridge, {
      initialEntry: "/",
      indexElement: <CountingOnboarding />,
      projectChildren: [{ path: "content", element: <div>Content Route</div> }],
    });

    expect(await screen.findByText("Content Route")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/project/p1/content");
    expect(router.state.location.search).toBe("?path=notes%2Fa.md");
    expect(onboardingMounts).toBe(0);
  });

  it("renders OnboardingPage normally when no projects exist and redirects missing or unconnected project routes without flashing them", async () => {
    const empty = makeBridge({ restoreProjects: async () => [], lastActiveProject: null });
    const { router: rootRouter, view: rootView } = renderAppRoute(empty.bridge, { initialEntry: "/" });
    expect(await screen.findByText("Onboarding Route")).toBeInTheDocument();
    expect(rootRouter.state.location.pathname).toBe("/");
    rootView.unmount();

    useAppStore.setState({ initializing: true, projects: new Map(), activeProjectId: null });
    let projectMounts = 0;
    function CountingProject() {
      projectMounts += 1;
      return <div>Project Route</div>;
    }
    const unconnected = makeBridge({
      surface: "web",
      baseUrl: "",
      startup: { redirectMissingProjectToIndex: true, restoreFailureNotice: "connect-failed" },
    });
    const { router: webRouter } = renderAppRoute(unconnected.bridge, {
      initialEntry: "/project/gone",
      indexElement: <div>Connect Route</div>,
      projectElement: <CountingProject />,
    });

    expect(await screen.findByText("Connect Route")).toBeInTheDocument();
    expect(webRouter.state.location.pathname).toBe("/");
    expect(projectMounts).toBe(0);
  });

  it("preserves web deep link query on index and never deadlocks when a corrupted lastRoute resolves back to root", async () => {
    const web = makeBridge({
      surface: "web",
      startup: { redirectMissingProjectToIndex: true, restoreFailureNotice: "connect-failed" },
    });
    const { router: deepRouter, view: deepView } = renderAppRoute(web.bridge, {
      initialEntry: "/?base=https%3A%2F%2Fremote.example&token=tok",
      indexElement: <div>Connect Route</div>,
    });
    expect(await screen.findByText("Connect Route")).toBeInTheDocument();
    expect(deepRouter.state.location.search).toBe("?base=https%3A%2F%2Fremote.example&token=tok");
    deepView.unmount();

    useAppStore.setState({ initializing: true, projects: new Map(), activeProjectId: null });
    localStorage.setItem("spherse:last-route:p1", "/../..");
    const corrupted = makeBridge();
    renderAppRoute(corrupted.bridge, { initialEntry: "/" });
    expect(await screen.findByText("Onboarding Route")).toBeInTheDocument();
  });
});
