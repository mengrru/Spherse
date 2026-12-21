import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { HostBridgeProvider } from "./context/host-bridge-context";
import { createMockHostBridge } from "./test/host-bridge";
import { createTestQueryClient } from "./test/render";
import { useAppStore } from "./stores/app-store";
import { useBusStore } from "./stores/bus-store";
import { useSettingsStore } from "./stores/settings-store";
import type { AuthHostApi, HostBridge, ProjectHostApi } from "./lib/host-bridge";
import { App } from "./App";

const mockReconnect = vi.hoisted(() => vi.fn(async () => {}));
const mockGetSharedRpcClient = vi.hoisted(() =>
  vi.fn(() => ({
    reconnect: mockReconnect,
    call: vi.fn(async () => ({ app: ["connection.capabilities"], projects: [] })),
    onReopen: vi.fn(() => () => {}),
    onClosed: vi.fn(() => () => {}),
  })),
);

vi.mock("./lib/rpc/shared", () => ({
  getSharedRpcClient: mockGetSharedRpcClient,
  disposeOtherSharedRpcClients: vi.fn(),
  reconnectSharedRpcClientIfNeeded: vi.fn(),
}));

function makeBrowserBridge(options: {
  restoreProjects: ReturnType<typeof vi.fn>;
  auth?: AuthHostApi;
}): HostBridge {
  const project: ProjectHostApi = {
    openMode: "create-name",
    selectDirectory: vi.fn(async () => null),
    selectSkillZip: vi.fn(async () => null),
    openProject: vi.fn(async () => null),
    restoreProjects: options.restoreProjects as ProjectHostApi["restoreProjects"],
    addOpenProject: vi.fn(async () => {}),
    closeProject: vi.fn(async () => {}),
    openProjectFolder: vi.fn(async () => {}),
    openFileExternal: vi.fn(async () => {}),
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
