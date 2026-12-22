import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryRouter, RouterProvider } from "react-router";
import { toast } from "sonner";
import { I18nProvider } from "@spherse/i18n/react";
import { HostBridgeProvider } from "@spherse/app/host-bridge-context";
import { useAppStore } from "@spherse/app/stores/app";
import { useBusStore } from "@spherse/app/stores/bus";
import { disposeSharedRpcClients } from "@spherse/app/lib/rpc/shared";
import {
  clearWebConnection,
  createWebHostBridge,
  persistWebConnection,
  readWebConnection,
} from "../host-bridge-web";
import { resetWebVersionGuard } from "../version-guard";
import { MobileConnectPage } from "../pages/MobileConnectPage";

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}));

const rpcMocks = vi.hoisted(() => ({
  ephemeralCall: vi.fn(),
  ephemeralDispose: vi.fn(),
}));

vi.mock("@spherse/app/lib/rpc/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spherse/app/lib/rpc/shared")>();
  return {
    ...actual,
    createEphemeralRpcClient: vi.fn(() => ({
      call: rpcMocks.ephemeralCall,
      dispose: rpcMocks.ephemeralDispose,
    })),
  };
});

function renderConnectPage(initialEntry = "/") {
  const bridge = createWebHostBridge();
  const router = createMemoryRouter(
    [
      { path: "/", element: <MobileConnectPage /> },
      { path: "/project/:projectId", element: <div>Project Page</div> },
      { path: "/project/:projectId/chat/:sessionId", element: <div>Chat Page</div> },
    ],
    { initialEntries: [initialEntry] },
  );

  const result = render(
    <I18nProvider locale="zh-CN">
      <HostBridgeProvider bridge={bridge}>
        <RouterProvider router={router} />
      </HostBridgeProvider>
    </I18nProvider>,
  );

  return { ...result, router, bridge };
}

function mockSuccessfulServer(opts?: { projects?: Array<{ id: string; name: string }>; appVersion?: string }) {
  const projects = opts?.projects ?? [{ id: "p1", name: "Demo" }];
  const appVersion = opts?.appVersion ?? "0.1.2";

  rpcMocks.ephemeralCall.mockImplementation(async (method: string, params?: Record<string, unknown>) => {
    if (method === "connection.projects") return projects;
    if (method === "connection.projectInfo" && params?.projectId === "p1") {
      return { id: "p1", name: "Demo", rootPath: "/data/p1" };
    }
    throw new Error(`unexpected rpc call: ${method}`);
  });

  vi.mocked(fetch).mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes("/api/connection/info")) {
      return {
        ok: true,
        json: async () => ({ appVersion }),
      } as Response;
    }
    return { ok: false, status: 404, statusText: "Not Found", text: async () => "" } as Response;
  });
}

describe("MobileConnectPage", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    clearWebConnection();
    resetWebVersionGuard();
    useBusStore.getState().teardown();
    disposeSharedRpcClients();
    useAppStore.setState({
      connection: { baseUrl: "", accessToken: null },
      projects: new Map(),
      activeProjectId: null,
      initializing: false,
    });
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
    vi.spyOn(useBusStore.getState(), "init").mockResolvedValue();
  });

  afterEach(() => {
    cleanup();
    act(() => {
      resetWebVersionGuard();
    });
    useBusStore.getState().teardown();
    disposeSharedRpcClients();
    useAppStore.setState({
      connection: { baseUrl: "", accessToken: null },
      projects: new Map(),
      activeProjectId: null,
      initializing: false,
    });
    localStorage.clear();
    clearWebConnection();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("strips deep-link params immediately, requires explicit confirmation, and does not write localStorage beforehand", async () => {
    const user = userEvent.setup();
    mockSuccessfulServer();

    const { router } = renderConnectPage(
      "/?base=https%3A%2F%2Fremote.example.com&token=secret-tok&targetPath=%2Fproject%2Fp1%2Fchat%2Fs1",
    );

    expect(await screen.findByText("确认连接到服务器")).toBeInTheDocument();
    expect(screen.getByText("https://remote.example.com")).toBeInTheDocument();
    expect(router.state.location.search).toBe("");
    expect(readWebConnection()).toBeNull();
    expect(fetch).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "确认连接" }));

    expect(await screen.findByText("Chat Page")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/project/p1/chat/s1");
    expect(readWebConnection()).toEqual({
      baseUrl: "https://remote.example.com",
      token: "secret-tok",
    });
    expect(toast.success).toHaveBeenCalledWith("已连接");
  });

  it("warns when deep link replaces a different saved connection and keeps old connection on cancel", async () => {
    const user = userEvent.setup();
    persistWebConnection({ baseUrl: "https://existing.example.com", token: "old-tok" });
    useAppStore.setState({ activeProjectId: "p-existing" });

    const { router } = renderConnectPage(
      "/?base=https%3A%2F%2Fnew-server.example.com&token=new-tok",
    );

    expect(await screen.findByText(/将替换当前已保存的连接/)).toHaveTextContent(
      "https://existing.example.com",
    );

    await user.click(screen.getByRole("button", { name: "取消" }));

    expect(await screen.findByText("Project Page")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/project/p-existing");
    expect(readWebConnection()).toEqual({
      baseUrl: "https://existing.example.com",
      token: "old-tok",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects insecure or malformed deep-link base URLs and strips orphan token params", async () => {
    const { router } = renderConnectPage("/?base=http%3A%2F%2Fevil.example.com&token=leak");

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("仅本地地址"));
    });
    expect(router.state.location.search).toBe("");
    expect(screen.queryByText("确认连接到服务器")).not.toBeInTheDocument();
    expect(readWebConnection()).toBeNull();
    expect(fetch).not.toHaveBeenCalled();

    cleanup();
    const { router: orphanRouter } = renderConnectPage("/?token=orphan-secret");
    await waitFor(() => {
      expect(orphanRouter.state.location.search).toBe("");
    });
    expect(screen.queryByText("确认连接到服务器")).not.toBeInTheDocument();
  });

  it("ignores malicious targetPath and falls back to first restored project", async () => {
    const user = userEvent.setup();
    mockSuccessfulServer();

    const { router } = renderConnectPage(
      "/?base=https%3A%2F%2Fremote.example.com&token=tok&targetPath=%2F%2Fevil.com%2Fphish",
    );

    await user.click(await screen.findByRole("button", { name: "确认连接" }));

    expect(await screen.findByText("Project Page")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/project/p1");
  });

  it("does not overwrite existing saved connection or trigger version guard when verification fails", async () => {
    const user = userEvent.setup();
    persistWebConnection({ baseUrl: "https://good.example.com", token: "good-tok" });

    rpcMocks.ephemeralCall.mockRejectedValue(new Error("rpc transport failed"));

    renderConnectPage("/");

    await user.click(screen.getByRole("button", { name: "手动输入" }));
    await user.type(screen.getByLabelText("服务器地址"), "https://bad.example.com");
    await user.type(screen.getByLabelText("访问令牌"), "wrong-tok");
    await user.click(screen.getByRole("button", { name: "连接" }));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("rpc transport failed"));
    });
    expect(rpcMocks.ephemeralDispose).toHaveBeenCalledTimes(1);
    expect(readWebConnection()).toEqual({
      baseUrl: "https://good.example.com",
      token: "good-tok",
    });
    const calledUrls = vi.mocked(fetch).mock.calls.map((c) => String(c[0]));
    expect(calledUrls.some((u) => u.includes("/api/connection/info"))).toBe(false);
  });

  it("defers navigation when server version is incompatible until user dismisses overlay", async () => {
    const user = userEvent.setup();
    mockSuccessfulServer({ appVersion: "2.0.0" });

    const { router } = renderConnectPage(
      "/?base=https%3A%2F%2Fremote.example.com&token=tok",
    );

    await user.click(await screen.findByRole("button", { name: "确认连接" }));

    expect(await screen.findByText("桌面端版本不兼容")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");

    await user.click(screen.getByRole("button", { name: "暂不升级，继续使用" }));

    expect(await screen.findByText("Project Page")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/project/p1");
  });

  it("shows disconnect button only when a saved connection exists", () => {
    renderConnectPage("/");
    expect(screen.queryByRole("button", { name: "断开连接" })).not.toBeInTheDocument();

    cleanup();
    persistWebConnection({ baseUrl: "https://saved.example.com", token: "tok" });
    renderConnectPage("/");
    expect(screen.getByRole("button", { name: "断开连接" })).toBeInTheDocument();
  });

  it("handles in-page deep-link searchParams changes and prevents duplicate concurrent submissions", async () => {
    const user = userEvent.setup();
    let resolveProjects!: (res: unknown[]) => void;
    rpcMocks.ephemeralCall.mockImplementation((method: string) => {
      if (method === "connection.projects") {
        return new Promise<unknown[]>((resolve) => {
          resolveProjects = resolve;
        });
      }
      return Promise.resolve([]);
    });
    vi.mocked(fetch).mockImplementation((input) => {
      const url = String(input);
      if (url.includes("/api/connection/info")) {
        return Promise.resolve({ ok: true, json: async () => ({ appVersion: "0.1.2" }) } as Response);
      }
      return Promise.resolve({ ok: true, json: async () => [] } as Response);
    });

    const { router } = renderConnectPage("/");
    await user.click(screen.getByRole("button", { name: "手动输入" }));
    expect(screen.getByLabelText("服务器地址")).toBeInTheDocument();

    await act(async () => {
      await router.navigate("/?base=https%3A%2F%2Fdynamic.example.com&token=dyn-tok");
    });

    const confirmBtn = await screen.findByRole("button", { name: "确认连接" });
    await user.dblClick(confirmBtn);

    expect(screen.getByText("正在连接…")).toBeInTheDocument();
    expect(rpcMocks.ephemeralCall).toHaveBeenCalledTimes(1);

    resolveProjects([]);
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("已连接");
    });
  });

  it("switches to scan mode and back to menu", async () => {
    const user = userEvent.setup();
    renderConnectPage("/");

    await user.click(screen.getByRole("button", { name: "扫码连接" }));
    expect(await screen.findByText("当前设备不支持扫码，请改用手动输入")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(screen.getByRole("button", { name: "扫码连接" })).toBeInTheDocument();
  });
});
