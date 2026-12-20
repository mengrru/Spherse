import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import type { AuthHostApi, CloudAuthCallbackNotice, CloudAuthState } from "../../lib/host-bridge";
import { createMockHostBridge } from "../../test/host-bridge";
import { renderWithProviders } from "../../test/render";
import { useSettingsStore } from "../../stores/settings-store";
import { useAppUiStore } from "../../stores/app-ui-store";
import { AuthNoticeBridge } from "./AuthNoticeBridge";

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

function makeAuthApi(notice: CloudAuthCallbackNotice | null, refreshResult: CloudAuthState): AuthHostApi {
  let pending = notice;
  return {
    providers: ["github"],
    getAuthState: vi.fn(async () => refreshResult),
    refreshAuthState: vi.fn(async () => refreshResult),
    onAuthStateChange: vi.fn(() => () => {}),
    signInWithOAuth: vi.fn(),
    signOut: vi.fn(async () => {}),
    consumeCallbackNotice: vi.fn(() => {
      const value = pending;
      pending = null;
      return value;
    }),
  };
}

describe("AuthNoticeBridge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsStore.setState({ loaded: false, locale: "en" });
    useAppUiStore.setState({ settingsModalOpen: false, settingsModalTab: null });
  });

  it("waits for prefs loaded, verifies session, then shows success toast and opens account tab", async () => {
    const auth = makeAuthApi(
      { kind: "signed-in" },
      {
        status: "signed-in",
        user: { id: "u-1", email: null, displayName: "Alice", avatarUrl: null, provider: "github" },
      },
    );
    const bridge = createMockHostBridge({ surface: "browser", channel: "local", auth });

    renderWithProviders(<AuthNoticeBridge />, { bridge, locale: "en" });

    expect(auth.consumeCallbackNotice).not.toHaveBeenCalled();

    act(() => {
      useSettingsStore.setState({ loaded: true });
    });

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("Signed in successfully");
    });
    expect(auth.refreshAuthState).toHaveBeenCalledTimes(1);
    expect(useAppUiStore.getState().settingsModalOpen).toBe(true);
    expect(useAppUiStore.getState().settingsModalTab).toBe("account");
  });

  it("shows cookie-blocked error when signed-in callback verifies as signed-out", async () => {
    useSettingsStore.setState({ loaded: true });
    const auth = makeAuthApi({ kind: "signed-in" }, { status: "signed-out" });
    const bridge = createMockHostBridge({ surface: "browser", channel: "local", auth });

    renderWithProviders(<AuthNoticeBridge />, { bridge, locale: "zh-CN" });

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("未能保存登录状态，请检查浏览器是否拦截了 Cookie");
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(useAppUiStore.getState().settingsModalOpen).toBe(false);
  });

  it("maps callback error codes to corresponding toasts", () => {
    useSettingsStore.setState({ loaded: true });

    const cancelledAuth = makeAuthApi({ kind: "error", code: "cancelled" }, { status: "signed-out" });
    const { unmount } = renderWithProviders(<AuthNoticeBridge />, {
      bridge: createMockHostBridge({ surface: "browser", channel: "dev", auth: cancelledAuth }),
      locale: "zh-CN",
    });
    expect(toast.info).toHaveBeenCalledWith("已取消登录授权");
    unmount();

    const expiredAuth = makeAuthApi({ kind: "error", code: "session_expired" }, { status: "signed-out" });
    const { unmount: unmount2 } = renderWithProviders(<AuthNoticeBridge />, {
      bridge: createMockHostBridge({ surface: "browser", channel: "local", auth: expiredAuth }),
      locale: "zh-CN",
    });
    expect(toast.error).toHaveBeenCalledWith("登录会话已过期，请重新尝试");
    unmount2();

    const failedAuth = makeAuthApi({ kind: "error", code: "oauth_failed" }, { status: "signed-out" });
    const { unmount: unmount3 } = renderWithProviders(<AuthNoticeBridge />, {
      bridge: createMockHostBridge({ surface: "browser", channel: "local", auth: failedAuth }),
      locale: "zh-CN",
    });
    expect(toast.error).toHaveBeenCalledWith("登录失败，请稍后重试");
    unmount3();

    const timeoutAuth = makeAuthApi({ kind: "error", code: "upstream_timeout" }, { status: "signed-out" });
    renderWithProviders(<AuthNoticeBridge />, {
      bridge: createMockHostBridge({ surface: "browser", channel: "local", auth: timeoutAuth }),
      locale: "zh-CN",
    });
    expect(toast.error).toHaveBeenCalledWith("连接登录服务超时，请检查网络后重试");
  });

  it("shows timeout toast when signed-in callback verification times out", async () => {
    useSettingsStore.setState({ loaded: true });
    const auth = makeAuthApi({ kind: "signed-in" }, { status: "error", code: "timeout" });
    renderWithProviders(<AuthNoticeBridge />, {
      bridge: createMockHostBridge({ surface: "browser", channel: "prod", auth }),
      locale: "zh-CN",
    });

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("登录完成但验证状态超时，请稍后在设置中重试");
    });
  });

  it("does nothing on non-browser surfaces and activates on browser prod channel", () => {
    useSettingsStore.setState({ loaded: true });
    const desktopAuth = makeAuthApi({ kind: "error", code: "oauth_failed" }, { status: "signed-out" });
    const { unmount } = renderWithProviders(<AuthNoticeBridge />, {
      bridge: createMockHostBridge({ surface: "desktop", channel: "local", auth: desktopAuth }),
    });
    expect(desktopAuth.consumeCallbackNotice).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    unmount();

    const prodAuth = makeAuthApi({ kind: "error", code: "oauth_failed" }, { status: "signed-out" });
    renderWithProviders(<AuthNoticeBridge />, {
      bridge: createMockHostBridge({ surface: "browser", channel: "prod", auth: prodAuth }),
      locale: "zh-CN",
    });
    expect(prodAuth.consumeCallbackNotice).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith("登录失败，请稍后重试");
  });
});
