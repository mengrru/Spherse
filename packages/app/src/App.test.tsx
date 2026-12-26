import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useLayoutEffect } from "react";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { HostBridgeProvider } from "./context/host-bridge-context";
import { createMockHostBridge } from "./test/host-bridge";
import { createTestQueryClient } from "./test/render";
import { useAppStore } from "./stores/app-store";
import { useBusStore } from "./stores/bus-store";
import { useSettingsStore } from "./stores/settings-store";
import type { AuthHostApi, HostBridge, ProjectSessionHostApi } from "./lib/host-bridge";
import { App } from "./App";

const mockPreloadProjectScope = vi.hoisted(() => vi.fn());
const mockReconnect = vi.hoisted(() => vi.fn(async () => {}));
const mockGetSharedRpcClient = vi.hoisted(() =>
  vi.fn(() => ({
    reconnect: mockReconnect,
    call: vi.fn(async () => ({ app: ["connection.capabilities"], projects: [] })),
    onReopen: vi.fn(() => () => {}),
    onClosed: vi.fn(() => () => {}),
  })),
);

vi.mock("./route-preload", () => ({
  preloadProjectScope: mockPreloadProjectScope,
}));

vi.mock("./lib/rpc/shared", () => ({
  getSharedRpcClient: mockGetSharedRpcClient,
  disposeOtherSharedRpcClients: vi.fn(),
  reconnectSharedRpcClientIfNeeded: vi.fn(),
}));

function makeBrowserBridge(options: {
  restoreProjects: ReturnType<typeof vi.fn>;
  auth?: AuthHostApi;
}): HostBridge {
  const project: ProjectSessionHostApi = {
    restoreProjects: options.restoreProjects as ProjectSessionHostApi["restoreProjects"],
    setLastActiveProject: vi.fn(async () => {}),
    getLastActiveProject: vi.fn(async () => null),
  };
  return createMockHostBridge({
    surface: "browser",
    startup: {
      redirectMissingProjectToIndex: true,
      restoreFailureNotice: "runtime-recovery",
    },
    getServerBaseUrl: async () => "http://localhost:5173",
    project,
    browserProject: {
      createProject: vi.fn(async (name: string) => ({ projectId: `p-${name}` })),
      createQuickStartProject: vi.fn(async () => ({ projectId: "p-quickstart" })),
      importProjectZip: vi.fn(async () => ({ projectId: "p-imported" })),
      exportProjectZip: vi.fn(async () => ({ filename: "backup.zip" })),
    },
    ...(options.auth ? { auth: options.auth } : {}),
  });
}

function renderApp(bridge: HostBridge, initialEntry = "/") {
  const queryClient = createTestQueryClient();
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: <App />,
        children: [
          { index: true, element: <div data-testid="index-route">index</div> },
          { path: "project/:projectId", element: <div data-testid="project-route">project</div> },
        ],
      },
    ],
    { initialEntries: [initialEntry] },
  );
  return render(
    <QueryClientProvider client={queryClient}>
      <HostBridgeProvider bridge={bridge}>
        <RouterProvider router={router} />
      </HostBridgeProvider>
    </QueryClientProvider>,
  );
}

describe("App startup recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({
      connection: { baseUrl: "", accessToken: null },
      projects: new Map(),
      activeProjectId: null,
      initializing: true,
      restoreError: null,
    });
    useBusStore.setState({
      status: "idle",
      resumedAt: null,
      init: vi.fn(async () => {}),
    } as never);
    useSettingsStore.setState({
      locale: "zh-CN",
      loaded: true,
      loadPrefs: vi.fn(async () => {}),
    } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows StartupRecoveryView on timeout without toasting unexpected error or consuming OAuth notice early, then recovers on retry", async () => {
    const toastErrorSpy = vi.spyOn(toast, "error").mockImplementation(() => "");
    const consumeCallbackNotice = vi.fn(() => ({ kind: "signed-in" as const }));
    const refreshAuthState = vi.fn(async () => ({
      status: "signed-in" as const,
      user: { id: "u1", email: null, displayName: "A", avatarUrl: null, provider: "github" as const },
    }));
    const auth: AuthHostApi = {
      providers: ["github"],
      getAuthState: refreshAuthState,
      refreshAuthState,
      onAuthStateChange: vi.fn(() => () => {}),
      signInWithOAuth: vi.fn(),
      signOut: vi.fn(async () => {}),
      consumeCallbackNotice,
    };

    const restoreProjects = vi
      .fn()
      .mockRejectedValueOnce(new Error("spherse runtime worker boot timeout"))
      .mockResolvedValueOnce([
        { id: "p1", path: "/p1", name: "Demo", lastOpened: "2026-01-01T00:00:00.000Z" },
      ]);
    const bridge = makeBrowserBridge({ restoreProjects, auth });
    const user = userEvent.setup();

    renderApp(bridge);

    expect(await screen.findByRole("alert")).toHaveTextContent("本地运行环境启动超时");
    expect(toastErrorSpy).not.toHaveBeenCalled();
    expect(consumeCallbackNotice).not.toHaveBeenCalled();
    expect(screen.queryByTestId("index-route")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "重试" }));

    await waitFor(() => {
      expect(screen.getByTestId("project-route")).toBeInTheDocument();
      expect(consumeCallbackNotice).toHaveBeenCalledTimes(1);
    });
    expect(mockReconnect).toHaveBeenCalledTimes(1);
    expect(restoreProjects).toHaveBeenCalledTimes(2);
    expect(useAppStore.getState().restoreError).toBeNull();
  });

  it("keeps StartupRecoveryView and does not double-boot when retry reconnect fails", async () => {
    const restoreProjects = vi.fn().mockRejectedValueOnce(new Error("init crashed"));
    mockReconnect.mockRejectedValueOnce(new Error("reconnect still dead"));
    const bridge = makeBrowserBridge({ restoreProjects });
    const user = userEvent.setup();

    renderApp(bridge);

    expect(await screen.findByRole("alert")).toHaveTextContent("本地运行环境启动失败");
    await user.click(screen.getByRole("button", { name: "重试" }));

    await waitFor(() => {
      expect(mockReconnect).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: "重试" })).not.toBeDisabled();
    });
    expect(restoreProjects).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().restoreError).toEqual({
      kind: "failed",
      message: "reconnect still dead",
    });
  });

  it("auto-recovers from restoreError when bus resumes without duplicating restore calls", async () => {
    const restoreProjects = vi
      .fn()
      .mockRejectedValueOnce(new Error("spherse runtime worker boot timeout"))
      .mockResolvedValueOnce([
        { id: "p1", path: "/p1", name: "Demo", lastOpened: "2026-01-01T00:00:00.000Z" },
      ]);
    const bridge = makeBrowserBridge({ restoreProjects });

    renderApp(bridge);
    expect(await screen.findByRole("alert")).toHaveTextContent("本地运行环境启动超时");

    act(() => {
      useBusStore.setState({ status: "open", resumedAt: Date.now() });
    });

    await waitFor(() => {
      expect(screen.getByTestId("project-route")).toBeInTheDocument();
    });
    expect(mockReconnect).not.toHaveBeenCalled();
    expect(restoreProjects).toHaveBeenCalledTimes(2);
  });

  it("suppresses useReconnectedSync while a manual retryRestore is already in flight", async () => {
    let releaseRetry!: () => void;
    const restoreProjects = vi
      .fn()
      .mockRejectedValueOnce(new Error("spherse runtime worker boot timeout"))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseRetry = () =>
              resolve([
                { id: "p1", path: "/p1", name: "Demo", lastOpened: "2026-01-01T00:00:00.000Z" },
              ]);
          }),
      );
    const bridge = makeBrowserBridge({ restoreProjects });
    const user = userEvent.setup();

    renderApp(bridge);
    expect(await screen.findByRole("alert")).toHaveTextContent("本地运行环境启动超时");

    await user.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(restoreProjects).toHaveBeenCalledTimes(2));

    act(() => {
      useBusStore.setState({ status: "open", resumedAt: Date.now() });
    });
    expect(restoreProjects).toHaveBeenCalledTimes(2);

    releaseRetry();
    await waitFor(() => {
      expect(screen.getByTestId("project-route")).toBeInTheDocument();
    });
    expect(restoreProjects).toHaveBeenCalledTimes(2);
  });
});

function MountProbe({ testId, onMount }: { testId: string; onMount: () => void }) {
  const location = useLocation();
  useLayoutEffect(() => {
    onMount();
  }, [onMount]);
  return <div data-testid={testId}>{`${location.pathname}${location.search}`}</div>;
}

function renderAppWithProbes(
  bridge: HostBridge,
  options: {
    initialEntry?: string;
    onIndexMount: () => void;
    onProjectMount: () => void;
  },
) {
  const queryClient = createTestQueryClient();
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: <App />,
        children: [
          {
            index: true,
            element: <MountProbe testId="index-route" onMount={options.onIndexMount} />,
          },
          {
            path: "project/:projectId/*",
            element: <MountProbe testId="project-route" onMount={options.onProjectMount} />,
          },
          {
            path: "project/:projectId",
            element: <MountProbe testId="project-route" onMount={options.onProjectMount} />,
          },
        ],
      },
    ],
    { initialEntries: [options.initialEntry ?? "/"] },
  );
  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <HostBridgeProvider bridge={bridge}>
        <RouterProvider router={router} />
      </HostBridgeProvider>
    </QueryClientProvider>,
  );
  return { ...rendered, router };
}

describe("App startup anti-flash navigation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    useAppStore.setState({
      connection: { baseUrl: "", accessToken: null },
      projects: new Map(),
      activeProjectId: null,
      initializing: true,
      restoreError: null,
    });
    useBusStore.setState({
      status: "idle",
      resumedAt: null,
      init: vi.fn(async () => {}),
    } as never);
    useSettingsStore.setState({
      locale: "zh-CN",
      loaded: true,
      loadPrefs: vi.fn(async () => {}),
    } as never);
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("navigates directly to the restored project and warms ProjectScope without mounting index onboarding", async () => {
    localStorage.setItem("spherse:last-route:p1", "/chat/s1");
    let releaseRestore!: () => void;
    const restoreProjects = vi.fn(
      () =>
        new Promise((resolve) => {
          releaseRestore = () =>
            resolve([
              { id: "p1", path: "/p1", name: "Demo", lastOpened: "2026-01-01T00:00:00.000Z" },
            ]);
        }),
    );
    const bridge = makeBrowserBridge({ restoreProjects });
    const onIndexMount = vi.fn();
    const onProjectMount = vi.fn();

    const { router } = renderAppWithProbes(bridge, { onIndexMount, onProjectMount });

    await waitFor(() => {
      expect(restoreProjects).toHaveBeenCalledTimes(1);
    });
    expect(useAppStore.getState().initializing).toBe(true);
    expect(onIndexMount).not.toHaveBeenCalled();

    releaseRestore();
    await waitFor(() => {
      expect(screen.getByTestId("project-route")).toHaveTextContent("/project/p1/chat/s1");
    });
    expect(mockPreloadProjectScope).toHaveBeenCalledTimes(1);
    expect(onIndexMount).not.toHaveBeenCalled();
    expect(onProjectMount).toHaveBeenCalledTimes(1);

    await act(async () => {
      await router.navigate("/");
    });
    expect(screen.getByTestId("index-route")).toBeInTheDocument();
    expect(onIndexMount).toHaveBeenCalledTimes(1);
  });

  it("never mounts index onboarding when recovering from StartupRecoveryView via retry or bus reconnect", async () => {
    const restoreProjects = vi
      .fn()
      .mockRejectedValueOnce(new Error("spherse runtime worker boot timeout"))
      .mockResolvedValueOnce([
        { id: "p1", path: "/p1", name: "Demo", lastOpened: "2026-01-01T00:00:00.000Z" },
      ]);
    const bridge = makeBrowserBridge({ restoreProjects });
    const onIndexMount = vi.fn();
    const onProjectMount = vi.fn();
    const user = userEvent.setup();

    const first = renderAppWithProbes(bridge, { onIndexMount, onProjectMount });
    expect(await screen.findByRole("alert")).toHaveTextContent("本地运行环境启动超时");
    expect(onIndexMount).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => {
      expect(screen.getByTestId("project-route")).toHaveTextContent("/project/p1");
    });
    expect(onIndexMount).not.toHaveBeenCalled();
    expect(onProjectMount).toHaveBeenCalledTimes(1);
    first.unmount();

    useAppStore.setState({
      connection: { baseUrl: "", accessToken: null },
      projects: new Map(),
      activeProjectId: null,
      initializing: true,
      restoreError: null,
    });
    useBusStore.setState({
      status: "idle",
      resumedAt: null,
      init: vi.fn(async () => {}),
    } as never);
    const busRestore = vi
      .fn()
      .mockRejectedValueOnce(new Error("spherse runtime worker boot timeout"))
      .mockResolvedValueOnce([
        { id: "p2", path: "/p2", name: "Demo2", lastOpened: "2026-01-01T00:00:00.000Z" },
      ]);
    const busBridge = makeBrowserBridge({ restoreProjects: busRestore });
    const onIndexMountBus = vi.fn();
    const onProjectMountBus = vi.fn();

    renderAppWithProbes(busBridge, {
      onIndexMount: onIndexMountBus,
      onProjectMount: onProjectMountBus,
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("本地运行环境启动超时");
    act(() => {
      useBusStore.setState({ status: "open", resumedAt: Date.now() });
    });
    await waitFor(() => {
      expect(screen.getByTestId("project-route")).toHaveTextContent("/project/p2");
    });
    expect(onIndexMountBus).not.toHaveBeenCalled();
    expect(onProjectMountBus).toHaveBeenCalledTimes(1);
  });

  it("mounts index onboarding immediately when no projects exist", async () => {
    const restoreProjects = vi.fn().mockResolvedValue([]);
    const bridge = makeBrowserBridge({ restoreProjects });
    const onIndexMount = vi.fn();
    const onProjectMount = vi.fn();

    renderAppWithProbes(bridge, { onIndexMount, onProjectMount });

    await waitFor(() => {
      expect(screen.getByTestId("index-route")).toBeInTheDocument();
    });
    expect(onIndexMount).toHaveBeenCalledTimes(1);
    expect(onProjectMount).not.toHaveBeenCalled();
  });

  it("redirects stale project route to index before clearing initializing when baseUrl is empty or restore fails", async () => {
    const toastErrorSpy = vi.spyOn(toast, "error").mockImplementation(() => "");
    const emptyBridge = createMockHostBridge({
      surface: "web",
      startup: {
        redirectMissingProjectToIndex: true,
        restoreFailureNotice: "connect-failed",
      },
      getServerBaseUrl: async () => "",
    });
    const onIndexMount1 = vi.fn();
    const onProjectMount1 = vi.fn();

    const first = renderAppWithProbes(emptyBridge, {
      initialEntry: "/project/stale",
      onIndexMount: onIndexMount1,
      onProjectMount: onProjectMount1,
    });
    await waitFor(() => {
      expect(screen.getByTestId("index-route")).toBeInTheDocument();
    });
    expect(onProjectMount1).not.toHaveBeenCalled();
    first.unmount();

    useAppStore.setState({
      connection: { baseUrl: "", accessToken: null },
      projects: new Map(),
      activeProjectId: null,
      initializing: true,
      restoreError: null,
    });
    const failingBridge = createMockHostBridge({
      surface: "web",
      startup: {
        redirectMissingProjectToIndex: true,
        restoreFailureNotice: "connect-failed",
      },
      getServerBaseUrl: async () => "http://localhost:5173",
      project: {
        restoreProjects: vi.fn().mockRejectedValue(new Error("offline")),
        setLastActiveProject: vi.fn(async () => {}),
        getLastActiveProject: vi.fn(async () => null),
      },
    });
    const onIndexMount2 = vi.fn();
    const onProjectMount2 = vi.fn();

    renderAppWithProbes(failingBridge, {
      initialEntry: "/project/stale",
      onIndexMount: onIndexMount2,
      onProjectMount: onProjectMount2,
    });
    await waitFor(() => {
      expect(screen.getByTestId("index-route")).toBeInTheDocument();
    });
    expect(onProjectMount2).not.toHaveBeenCalled();
    expect(toastErrorSpy).toHaveBeenCalledTimes(1);
  });

  it("redirects stale project route to index before clearing initializing when connected host has zero projects", async () => {
    const emptyProjectsBridge = makeBrowserBridge({
      restoreProjects: vi.fn().mockResolvedValue([]),
    });
    const onIndexMount = vi.fn();
    const onProjectMount = vi.fn();

    renderAppWithProbes(emptyProjectsBridge, {
      initialEntry: "/project/stale",
      onIndexMount,
      onProjectMount,
    });
    await waitFor(() => {
      expect(screen.getByTestId("index-route")).toBeInTheDocument();
    });
    expect(onProjectMount).not.toHaveBeenCalled();
    expect(onIndexMount).toHaveBeenCalledTimes(1);
  });

  it("preserves pre-hydrated document theme until prefs finish loading and then syncs document theme", async () => {
    document.documentElement.dataset.theme = "dark";
    document.documentElement.style.colorScheme = "dark";
    try {
      let resolvePrefs!: () => void;
      const loadPrefs = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolvePrefs = () => {
              useSettingsStore.setState({ loaded: true, theme: "light" });
              resolve();
            };
          }),
      );
      useSettingsStore.setState({
        locale: "zh-CN",
        theme: "system",
        loaded: false,
        loadPrefs,
      } as never);

      const bridge = makeBrowserBridge({
        restoreProjects: vi.fn().mockResolvedValue([]),
      });
      renderAppWithProbes(bridge, { onIndexMount: vi.fn(), onProjectMount: vi.fn() });

      await waitFor(() => {
        expect(loadPrefs).toHaveBeenCalledTimes(1);
      });
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(document.documentElement.style.colorScheme).toBe("dark");

      act(() => {
        resolvePrefs();
      });
      await waitFor(() => {
        expect(document.documentElement.dataset.theme).toBe("light");
        expect(document.documentElement.style.colorScheme).toBe("light");
      });
    } finally {
      delete document.documentElement.dataset.theme;
      document.documentElement.style.colorScheme = "";
    }
  });
});
