import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdateState } from "../../lib/host-bridge";
import { DOWNLOAD_PAGE_URL } from "../../lib/urls";
import { createMockHostBridge } from "../../test/host-bridge";
import { renderWithProviders } from "../../test/render";
import { createMockGlobalRpc } from "../../test/rpc";
import { UpdateChecker } from "./UpdateChecker";
import { useUpdateChecker } from "./use-update-checker";
import { clearStaticCacheAndReload } from "../../lib/pwa-update";

vi.mock("./use-update-checker", () => ({
  useUpdateChecker: vi.fn(),
}));

vi.mock("../../lib/pwa-update", () => ({
  clearStaticCacheAndReload: vi.fn(async () => undefined),
}));

const getConnectionInfo = vi.hoisted(() =>
  vi.fn(async () => ({ serverVersion: "1.0.0", authRequired: true, apiVersion: "1", appVersion: "3.4.5" })),
);

const mockGlobalRpc = createMockGlobalRpc({
  "connection.info": () => getConnectionInfo(),
});

vi.mock("../../lib/use-connection", () => ({
  useGlobalRpc: () => mockGlobalRpc,
}));

const check = vi.fn();
const acceptDownload = vi.fn();
const dismissUpdate = vi.fn();
const cancelDownload = vi.fn();
const acceptRestart = vi.fn();
const dismissRestart = vi.fn();

function mockHookState(state: Partial<UpdateState>) {
  vi.mocked(useUpdateChecker).mockReturnValue({
    state: { status: "idle", ...state } as UpdateState,
    check,
    acceptDownload,
    dismissUpdate,
    cancelDownload,
    acceptRestart,
    dismissRestart,
  });
}

let openExternal: ReturnType<typeof vi.fn<(url: string) => Promise<void>>>;

beforeAll(async () => {
  await import("../../components/markdown-content/MarkdownContent");
});

beforeEach(() => {
  vi.clearAllMocks();
  openExternal = vi.fn(async () => {});
});

afterEach(() => {
  vi.clearAllMocks();
});

function renderUpdateChecker() {
  const bridge = createMockHostBridge({
    openExternal,
    getAppVersion: vi.fn(async () => "1.2.3"),
    updater: {
      getAppVersion: vi.fn(async () => "1.2.3"),
    } as never,
  });
  renderWithProviders(<UpdateChecker />, { bridge });
}

describe("UpdateChecker", () => {
  it("loads the app version on mount and offers a manual check while idle", async () => {
    mockHookState({ status: "idle" });
    renderUpdateChecker();

    expect(await screen.findByText("v1.2.3")).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "检查更新" }));
    expect(check).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("button", { name: "清除缓存并更新" }),
    ).not.toBeInTheDocument();
  });

  it("offers cache clear and update on web host and shows busy state while clearing", async () => {
    mockHookState({ status: "idle" });
    const bridge = createMockHostBridge({
      surface: "web",
      getAppVersion: vi.fn(async () => "0.9.0-web"),
    });
    renderWithProviders(<UpdateChecker />, { bridge });

    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "清除缓存并更新" }),
    );
    expect(clearStaticCacheAndReload).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByRole("button", { name: "正在清除缓存..." }),
    ).toBeDisabled();
  });

  it("shows client and desktop versions without the update section when no updater channel exists (web host)", async () => {
    mockHookState({ status: "idle" });
    const bridge = createMockHostBridge({
      surface: "web",
      getAppVersion: vi.fn(async () => "0.9.0-web"),
    });
    renderWithProviders(<UpdateChecker />, { bridge });

    expect(await screen.findByText("v0.9.0-web")).toBeInTheDocument();
    expect(await screen.findByText("桌面端版本：v3.4.5")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "检查更新" })).not.toBeInTheDocument();
  });

  it("shows only browser app version on browser surface without fetching remote connection info", async () => {
    mockHookState({ status: "idle" });
    const bridge = createMockHostBridge({
      surface: "browser",
      getAppVersion: vi.fn(async () => "0.1.0-browser"),
    });
    renderWithProviders(<UpdateChecker />, { bridge });

    expect(await screen.findByText("v0.1.0-browser")).toBeInTheDocument();
    expect(getConnectionInfo).not.toHaveBeenCalled();
    expect(screen.queryByText(/桌面端版本/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "检查更新" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "清除缓存并更新" })).not.toBeInTheDocument();
  });

  it("shows a disabled checking button while checking", () => {
    mockHookState({ status: "checking" });
    renderUpdateChecker();

    expect(screen.getByRole("button", { name: "检查中..." })).toBeDisabled();
  });

  it("shows a disabled up-to-date button", () => {
    mockHookState({ status: "upToDate" });
    renderUpdateChecker();

    expect(screen.getByRole("button", { name: "已是最新版本" })).toBeDisabled();
  });

  it("offers retry and the download page on check errors", async () => {
    mockHookState({ status: "error" });
    renderUpdateChecker();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(check).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "前往官网下载" }));
    expect(openExternal).toHaveBeenCalledWith(DOWNLOAD_PAGE_URL);
  });

  it("renders a progress bar and cancel while downloading", async () => {
    mockHookState({ status: "downloading", percent: 42 });
    renderUpdateChecker();

    expect(screen.getByText("下载中 42%")).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(cancelDownload).toHaveBeenCalledTimes(1);
  });

  it("shows the update dialog with auto download when a version is available", async () => {
    mockHookState({ status: "available", version: "9.9.9", releaseNotes: "bug fixes" });
    renderUpdateChecker();

    expect(await screen.findByText("发现新版本 v9.9.9")).toBeInTheDocument();
    expect(screen.getByText("更新内容")).toBeInTheDocument();
    expect(await screen.findByText("bug fixes")).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "立即更新" }));
    expect(acceptDownload).toHaveBeenCalledTimes(1);
  });

  it("offers in-app background download on Windows (inAppUpdate) even with a downloadUrl", async () => {
    mockHookState({
      status: "available",
      version: "9.9.9",
      downloadUrl: "https://dl.example/Spherse-Setup-9.9.9-x64.exe",
      inAppUpdate: true,
    });
    renderUpdateChecker();

    const user = userEvent.setup();
    expect(await screen.findByText("发现新版本 v9.9.9")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "后台下载" }));
    expect(acceptDownload).toHaveBeenCalledTimes(1);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("falls back to manual download via openExternal when only a downloadUrl exists", async () => {
    mockHookState({ status: "available", version: "9.9.9", downloadUrl: "https://dl.example" });
    renderUpdateChecker();

    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "前往下载" }));
    expect(openExternal).toHaveBeenCalledWith("https://dl.example");
    expect(dismissUpdate).toHaveBeenCalledTimes(1);
  });

  it("shows the downloaded dialog with install-and-restart action", async () => {
    mockHookState({ status: "downloaded" });
    renderUpdateChecker();

    expect(await screen.findByText("更新已下载完成")).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "安装并重启" }));
    expect(acceptRestart).toHaveBeenCalledTimes(1);
    expect(dismissRestart).not.toHaveBeenCalled();
  });

  it("shows external update notes as literal list entries while preserving download", async () => {
    mockHookState({
      status: "available", version: "0.2.0", downloadUrl: "https://dl.example/app.dmg",
      releaseNotes: String.raw`- \!\[image\]\(https\:\/\/example\.com\) \<b\>hi\<\/b\> \*\*bold\*\* user\@example\.com
- https\:\/\/example\.com www\.example\.com`,
    });
    renderUpdateChecker();
    expect(await screen.findByText("更新内容")).toBeInTheDocument();
    const listItems = await screen.findAllByRole("listitem");
    expect(listItems).toHaveLength(2);
    expect(listItems[0]).toHaveTextContent("![image](https://example.com) <b>hi</b> **bold** user@example.com");
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getAllByRole("link", { name: "https://example.com" })[0]);
    expect(openExternal).toHaveBeenCalledWith("https://example.com");
    await userEvent.setup().click(screen.getByRole("button", { name: "前往下载" }));
    expect(openExternal).toHaveBeenCalledWith("https://dl.example/app.dmg");
  });
});
