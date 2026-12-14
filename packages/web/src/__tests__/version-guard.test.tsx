import { act, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { clearStaticCacheAndReload } from "@spherse/app/pwa-update";
import {
  clearWebConnection,
  persistWebConnection,
  readWebConnection,
} from "../host-bridge-web";
import { resetWebVersionGuard, runWebVersionGuard } from "../version-guard";

vi.mock("sonner", () => ({
  toast: {
    warning: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock("@spherse/app/pwa-update", () => ({
  clearStaticCacheAndReload: vi.fn(async () => {}),
}));

describe("runWebVersionGuard", () => {
  const originalFetch = globalThis.fetch;
  const originalLocation = Object.getOwnPropertyDescriptor(window, "location");

  beforeEach(() => {
    localStorage.clear();
    clearWebConnection();
    resetWebVersionGuard();
    vi.clearAllMocks();
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
  });

  afterEach(() => {
    act(() => {
      resetWebVersionGuard();
    });
    vi.useRealTimers();
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    if (originalLocation) {
      Object.defineProperty(window, "location", originalLocation);
    }
    localStorage.clear();
    clearWebConnection();
  });

  it("returns ok immediately without calling fetch when no connection exists", async () => {
    expect(await runWebVersionGuard()).toBe("ok");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("clears the 10s timeout in finally when fetch rejects", async () => {
    vi.useFakeTimers();
    persistWebConnection({ baseUrl: "https://server.example.com", token: "tok" });
    vi.mocked(fetch).mockRejectedValueOnce(new Error("network down"));

    expect(await runWebVersionGuard()).toBe("ok");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the 10s timeout in finally when response.json rejects", async () => {
    vi.useFakeTimers();
    persistWebConnection({ baseUrl: "https://server.example.com", token: "tok" });
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => {
        throw new SyntaxError("invalid json");
      },
    } as unknown as Response);

    expect(await runWebVersionGuard()).toBe("ok");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts after 10s timeout and returns ok cleanly", async () => {
    vi.useFakeTimers();
    persistWebConnection({ baseUrl: "https://server.example.com", token: "tok" });
    vi.mocked(fetch).mockImplementationOnce((_url, init) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    });

    const pending = runWebVersionGuard();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await pending).toBe("ok");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("returns ok when HTTP response is non-2xx", async () => {
    persistWebConnection({ baseUrl: "https://server.example.com", token: "tok" });
    vi.mocked(fetch).mockResolvedValueOnce({ ok: false, status: 503 } as Response);

    expect(await runWebVersionGuard()).toBe("ok");
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it("shows patch-mismatch warning with update action when web is outdated and deduplicates repeats", async () => {
    persistWebConnection({ baseUrl: "https://server.example.com", token: "tok" });
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({ appVersion: "0.1.5" }),
    } as Response);

    expect(await runWebVersionGuard()).toBe("patch-mismatch");
    expect(toast.warning).toHaveBeenCalledTimes(1);
    const [, options] = vi.mocked(toast.warning).mock.calls[0];
    expect(options).toBeDefined();
    const action = (options as { action?: { label: string; onClick: () => void } }).action;
    expect(action).toBeDefined();
    action!.onClick();
    expect(clearStaticCacheAndReload).toHaveBeenCalledTimes(1);

    expect(await runWebVersionGuard()).toBe("patch-mismatch");
    expect(toast.warning).toHaveBeenCalledTimes(1);
  });

  it("shows patch-mismatch warning without update action when web is newer than desktop", async () => {
    persistWebConnection({ baseUrl: "https://server.example.com", token: "tok" });
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ appVersion: "0.1.1" }),
    } as Response);

    expect(await runWebVersionGuard()).toBe("patch-mismatch");
    expect(toast.warning).toHaveBeenCalledTimes(1);
    const [, options] = vi.mocked(toast.warning).mock.calls[0];
    expect(options).toBeUndefined();
  });

  it("shows unknown warning when server omits appVersion or returns JSON null", async () => {
    persistWebConnection({ baseUrl: "https://server.example.com", token: "tok" });
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({}),
    } as Response);

    expect(await runWebVersionGuard()).toBe("unknown");
    expect(toast.warning).toHaveBeenCalledTimes(1);

    resetWebVersionGuard();
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => null,
    } as Response);

    expect(await runWebVersionGuard()).toBe("unknown");
    expect(toast.warning).toHaveBeenCalledTimes(2);
  });

  it("mounts VersionBlockOverlay for incompatible server and handles reload/dismiss without double callback", async () => {
    const user = userEvent.setup();
    persistWebConnection({ baseUrl: "https://server.example.com", token: "tok" });
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({ appVersion: "2.0.0" }),
    } as Response);

    const onDismiss = vi.fn();
    let result: string | undefined;
    await act(async () => {
      result = await runWebVersionGuard(onDismiss);
    });
    expect(result).toBe("incompatible");

    expect(await screen.findByText("桌面端版本不兼容")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "暂不升级，继续使用" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.queryByText("桌面端版本不兼容")).not.toBeInTheDocument();
    });

    const secondDismiss = vi.fn();
    expect(await runWebVersionGuard(secondDismiss)).toBe("ok");
    expect(secondDismiss).not.toHaveBeenCalled();
  });

  it("clears connection when clicking reconnect on VersionBlockOverlay", async () => {
    const user = userEvent.setup();
    const reloadSpy = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, reload: reloadSpy },
    });

    persistWebConnection({ baseUrl: "https://server.example.com", token: "tok" });
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ appVersion: "2.0.0" }),
    } as Response);

    let result: string | undefined;
    await act(async () => {
      result = await runWebVersionGuard();
    });
    expect(result).toBe("incompatible");
    await user.click(await screen.findByRole("button", { name: "重新连接" }));

    expect(readWebConnection()).toBeNull();
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it("triggers cache clear reload when clicking reload on VersionBlockOverlay", async () => {
    const user = userEvent.setup();
    persistWebConnection({ baseUrl: "https://server.example.com", token: "tok" });
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ appVersion: "2.0.0" }),
    } as Response);

    let result: string | undefined;
    await act(async () => {
      result = await runWebVersionGuard();
    });
    expect(result).toBe("incompatible");
    await user.click(await screen.findByRole("button", { name: "刷新页面" }));

    expect(clearStaticCacheAndReload).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "正在清除缓存并更新..." })).toBeDisabled();
  });

  it("discards stale startup response when a newer connection check supersedes it", async () => {
    let resolveOld!: (res: Response) => void;
    let resolveNew!: (res: Response) => void;

    vi.mocked(fetch)
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveNew = resolve;
          }),
      );

    const oldCheck = runWebVersionGuard(undefined, {
      baseUrl: "https://old.example.com",
      token: "old",
    });
    const newCheck = runWebVersionGuard(undefined, {
      baseUrl: "https://new.example.com",
      token: "new",
    });

    resolveNew({
      ok: true,
      json: async () => ({ appVersion: "0.1.2" }),
    } as Response);
    expect(await newCheck).toBe("ok");

    resolveOld({
      ok: true,
      json: async () => ({ appVersion: "9.0.0" }),
    } as Response);
    expect(await oldCheck).toBe("ok");
    expect(screen.queryByText("桌面端版本不兼容")).not.toBeInTheDocument();
  });

  it("unmounts stale incompatible overlay when a newer compatible server check succeeds", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ appVersion: "2.0.0" }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ appVersion: "0.1.2" }),
      } as Response);

    await act(async () => {
      expect(
        await runWebVersionGuard(undefined, { baseUrl: "https://old.example.com", token: "old" }),
      ).toBe("incompatible");
    });
    expect(await screen.findByText("桌面端版本不兼容")).toBeInTheDocument();

    await act(async () => {
      expect(
        await runWebVersionGuard(undefined, { baseUrl: "https://new.example.com", token: "new" }),
      ).toBe("ok");
    });
    expect(screen.queryByText("桌面端版本不兼容")).not.toBeInTheDocument();
  });

  it("updates mounted overlay appVersion and onDismiss callback when a newer incompatible check arrives", async () => {
    const user = userEvent.setup();
    vi.mocked(fetch)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ appVersion: "2.0.0" }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ appVersion: "3.0.0" }),
      } as Response);

    await act(async () => {
      expect(
        await runWebVersionGuard(undefined, { baseUrl: "https://old.example.com", token: "old" }),
      ).toBe("incompatible");
    });
    expect(await screen.findByText(/2\.0\.0/)).toBeInTheDocument();

    const nextDismiss = vi.fn();
    await act(async () => {
      expect(
        await runWebVersionGuard(nextDismiss, { baseUrl: "https://newer.example.com", token: "new" }),
      ).toBe("incompatible");
    });
    expect(await screen.findByText(/3\.0\.0/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "暂不升级，继续使用" }));
    expect(nextDismiss).toHaveBeenCalledTimes(1);
  });
});
