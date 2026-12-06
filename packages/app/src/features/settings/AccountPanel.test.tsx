import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import type { AuthHostApi, CloudAuthState } from "../../lib/host-bridge";
import { createMockHostBridge } from "../../test/host-bridge";
import { createTestQueryClient, renderWithProviders } from "../../test/render";
import { useAppUiStore } from "../../stores/app-ui-store";
import { AccountPanel } from "./AccountPanel";
import { SettingsModal } from "./index";

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

function createMockAuth(initial: CloudAuthState) {
  let state = initial;
  const listeners = new Set<(next: CloudAuthState) => void>();
  const api: AuthHostApi = {
    providers: ["github"],
    getAuthState: vi.fn(async () => state),
    refreshAuthState: vi.fn(async () => state),
    onAuthStateChange: vi.fn((cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    }),
    signInWithOAuth: vi.fn(),
    signOut: vi.fn(async () => {
      state = { status: "signed-out" };
      for (const listener of listeners) listener(state);
    }),
    consumeCallbackNotice: vi.fn(() => null),
  };
  return {
    api,
    emit(next: CloudAuthState) {
      state = next;
      for (const listener of listeners) listener(next);
    },
  };
}

describe("AccountPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAppUiStore.setState({ settingsModalOpen: false, settingsModalTab: null });
  });

  it("renders signed-out state and initiates GitHub OAuth sign-in", async () => {
    const user = userEvent.setup();
    const auth = createMockAuth({ status: "signed-out" });
    const bridge = createMockHostBridge({ surface: "browser", auth: auth.api });

    renderWithProviders(<AccountPanel />, { bridge });

    const btn = await screen.findByRole("button", { name: "使用 GitHub 登录" });
    await user.click(btn);

    expect(auth.api.signInWithOAuth).toHaveBeenCalledWith("github");
    expect(screen.getByRole("button", { name: "正在跳转…" })).toBeDisabled();
  });

  it("renders signed-in profile with no-referrer avatar fallback and handles sign-out", async () => {
    const user = userEvent.setup();
    const auth = createMockAuth({
      status: "signed-in",
      user: {
        id: "u-1",
        email: "alice@example.com",
        displayName: "Alice",
        avatarUrl: "https://avatars.githubusercontent.com/u/1",
        provider: "github",
      },
    });
    const bridge = createMockHostBridge({ surface: "browser", auth: auth.api });

    renderWithProviders(<AccountPanel />, { bridge });

    expect(await screen.findByText("Alice")).toBeInTheDocument();
    expect(screen.getByText("alice@example.com")).toBeInTheDocument();
    expect(screen.getByText("通过 GitHub 登录")).toBeInTheDocument();

    const img = screen.getByRole("img", { name: "Alice" });
    expect(img).toHaveAttribute("referrerpolicy", "no-referrer");
    fireEvent.error(img);
    expect(screen.queryByRole("img", { name: "Alice" })).not.toBeInTheDocument();
    expect(screen.getByText("A")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "退出登录" }));
    expect(auth.api.signOut).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("button", { name: "使用 GitHub 登录" })).toBeInTheDocument();
  });

  it("shows toast when sign-out fails", async () => {
    const user = userEvent.setup();
    const auth = createMockAuth({
      status: "signed-in",
      user: {
        id: "u-1",
        email: null,
        displayName: null,
        avatarUrl: null,
        provider: "github",
      },
    });
    auth.api.signOut = vi.fn(async () => {
      throw new Error("network");
    });
    const bridge = createMockHostBridge({ surface: "browser", auth: auth.api });

    renderWithProviders(<AccountPanel />, { bridge });
    expect(await screen.findByText("未命名用户")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "退出登录" }));
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("退出登录失败，请稍后重试");
    });
  });

  it("does not duplicate email when displayName falls back to email", async () => {
    const auth = createMockAuth({
      status: "signed-in",
      user: {
        id: "u-2",
        email: "only@example.com",
        displayName: "only@example.com",
        avatarUrl: null,
        provider: "github",
      },
    });
    const bridge = createMockHostBridge({ surface: "browser", auth: auth.api });

    renderWithProviders(<AccountPanel />, { bridge });
    expect(await screen.findAllByText("only@example.com")).toHaveLength(1);
  });

  it("renders error state and retries via refreshAuthState", async () => {
    const user = userEvent.setup();
    const auth = createMockAuth({ status: "error", code: "network" });
    auth.api.refreshAuthState = vi.fn(async (): Promise<CloudAuthState> => ({ status: "signed-out" }));
    const bridge = createMockHostBridge({ surface: "browser", auth: auth.api });

    renderWithProviders(<AccountPanel />, { bridge });

    expect(await screen.findByText(/无法连接云端服务/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));

    expect(auth.api.refreshAuthState).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("button", { name: "使用 GitHub 登录" })).toBeInTheDocument();
  });

  it("gates the Account tab in SettingsModal by cloud-auth feature gate (surface + channel) and bridge.auth, and syncs openSettings('account')", async () => {
    const auth = createMockAuth({ status: "signed-out" });
    const desktopBridge = createMockHostBridge({ surface: "desktop", channel: "local", auth: auth.api });
    const qc1 = createTestQueryClient();

    const { unmount } = renderWithProviders(<SettingsModal onClose={vi.fn()} />, {
      bridge: desktopBridge,
      queryClient: qc1,
    });
    expect(screen.queryByRole("tab", { name: "账号" })).not.toBeInTheDocument();
    unmount();

    const browserProdBridge = createMockHostBridge({ surface: "browser", channel: "prod", auth: auth.api });
    const qcProd = createTestQueryClient();
    const { unmount: unmountProd } = renderWithProviders(<SettingsModal onClose={vi.fn()} />, {
      bridge: browserProdBridge,
      queryClient: qcProd,
    });
    expect(screen.queryByRole("tab", { name: "账号" })).not.toBeInTheDocument();
    unmountProd();

    const browserBridgeNoAuth = createMockHostBridge({ surface: "browser", channel: "local" });
    const qc2 = createTestQueryClient();
    const { unmount: unmount2 } = renderWithProviders(<SettingsModal onClose={vi.fn()} />, {
      bridge: browserBridgeNoAuth,
      queryClient: qc2,
    });
    expect(screen.queryByRole("tab", { name: "账号" })).not.toBeInTheDocument();
    unmount2();

    const user = userEvent.setup();
    const browserBridge = createMockHostBridge({ surface: "browser", channel: "dev", auth: auth.api });
    const qc3 = createTestQueryClient();
    renderWithProviders(<SettingsModal onClose={vi.fn()} />, {
      bridge: browserBridge,
      queryClient: qc3,
    });
    expect(screen.getByRole("tab", { name: "账号" })).toBeInTheDocument();

    act(() => {
      useAppUiStore.getState().openSettings("account");
    });
    expect(await screen.findByRole("button", { name: "使用 GitHub 登录" })).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "通用" }));
    expect(screen.queryByRole("button", { name: "使用 GitHub 登录" })).not.toBeInTheDocument();

    act(() => {
      useAppUiStore.getState().openSettings("account");
    });
    expect(await screen.findByRole("button", { name: "使用 GitHub 登录" })).toBeInTheDocument();
  });
});
