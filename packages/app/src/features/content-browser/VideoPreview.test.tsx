import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@spherse/i18n/react";
import { toast } from "sonner";
import { HostBridgeProvider } from "../../context/host-bridge-context";
import { ProjectProvider } from "../../context/project-context";
import type { Surface } from "../../lib/host-bridge";
import { useAppStore } from "../../stores/app-store";
import { usePreviewTicketStore } from "../../stores/preview-ticket-store";
import { createMockHostBridge } from "../../test/host-bridge";
import { renderWithProviders } from "../../test/render";
import { createMockResourceClient } from "../../test/rpc";
import { VideoPreview } from "./VideoPreview";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

let currentTicket = "tkt-1";
const downloadFileApi = vi.fn(async (_filePath: string) => new Blob(["video-bytes"], { type: "video/webm" }));
const getPreviewUrlApi = vi.fn((filePath: string, version?: number) => {
  const base = `http://localhost:5173/api/projects/p1/preview/__ticket/${currentTicket}/${filePath}`;
  return version !== undefined ? `${base}?v=${version}` : base;
});
const mockResources = createMockResourceClient({
  getPreviewUrl: getPreviewUrlApi,
  downloadFile: downloadFileApi,
});

vi.mock("../../lib/use-connection", () => ({
  useResourceClient: () => mockResources,
  useConnection: () => ({ baseUrl: "http://localhost:5173", accessToken: null }),
}));

const openFileExternal = vi.fn(async () => {});
const desktopDownloadFile = vi.fn(async () => {});

function makeBridge(surface: Surface, saveBlob?: (filename: string, blob: Blob) => Promise<void>) {
  return createMockHostBridge({
    surface,
    ...(surface === "desktop"
      ? { desktopProject: { openFileExternal, downloadFile: desktopDownloadFile } as never }
      : {}),
    ...(saveBlob ? { saveBlob } : {}),
  });
}

describe("VideoPreview", () => {
  let pauseSpy: ReturnType<typeof vi.spyOn>;
  let loadSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    currentTicket = "tkt-1";
    getPreviewUrlApi.mockClear();
    downloadFileApi.mockReset();
    downloadFileApi.mockResolvedValue(new Blob(["video-bytes"], { type: "video/webm" }));
    desktopDownloadFile.mockReset();
    desktopDownloadFile.mockResolvedValue(undefined);
    openFileExternal.mockReset();
    openFileExternal.mockResolvedValue(undefined);
    vi.mocked(toast.error).mockClear();
    useAppStore.setState({
      connection: { baseUrl: "http://localhost:5173", accessToken: null },
    });
    usePreviewTicketStore.getState().clearAll();
    pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    loadSpy = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  });

  afterEach(() => {
    pauseSpy.mockRestore();
    loadSpy.mockRestore();
    vi.unstubAllGlobals();
  });

  it("renders a native video element with controls, playsInline, metadata preload, and accessible label", () => {
    renderWithProviders(<VideoPreview filePath="clips/demo.webm" refreshKey={0} />, {
      bridge: makeBridge("desktop"),
      projectRoot: "/data/proj",
    });

    const video = screen.getByLabelText("demo.webm") as HTMLVideoElement;
    expect(video.tagName).toBe("VIDEO");
    expect(video.controls).toBe(true);
    expect(video.playsInline).toBe(true);
    expect(video.getAttribute("preload")).toBe("metadata");
    expect(video.getAttribute("src")).toBe(
      "http://localhost:5173/api/projects/p1/preview/__ticket/tkt-1/clips/demo.webm",
    );
  });

  it("waits for preview ticket readiness when authed and keeps src stable across silent ticket rotation", () => {
    useAppStore.setState({
      connection: { baseUrl: "http://localhost:5173", accessToken: "secret" },
    });

    const view = renderWithProviders(<VideoPreview filePath="clips/demo.webm" refreshKey={0} />, {
      bridge: makeBridge("web"),
      projectRoot: "/data/proj",
    });

    expect(screen.queryByLabelText("demo.webm")).not.toBeInTheDocument();

    usePreviewTicketStore.getState().setTicket("p1", {
      baseUrl: "http://localhost:5173",
      ticket: "tkt-1",
      expiresAt: Date.now() + 60_000,
    });
    view.rerender(<VideoPreview filePath="clips/demo.webm" refreshKey={0} />);

    const video = screen.getByLabelText("demo.webm") as HTMLVideoElement;
    expect(video.getAttribute("src")).toContain("/__ticket/tkt-1/");

    currentTicket = "tkt-2";
    usePreviewTicketStore.getState().setTicket("p1", {
      baseUrl: "http://localhost:5173",
      ticket: "tkt-2",
      expiresAt: Date.now() + 120_000,
    });
    view.rerender(<VideoPreview filePath="clips/demo.webm" refreshKey={0} />);

    expect((screen.getByLabelText("demo.webm") as HTMLVideoElement).getAttribute("src")).toContain(
      "/__ticket/tkt-1/",
    );
  });

  it("pauses and releases the media element src when unmounted or switched to another file", () => {
    const view = renderWithProviders(<VideoPreview filePath="clips/first.webm" refreshKey={0} />, {
      bridge: makeBridge("desktop"),
      projectRoot: "/data/proj",
    });
    const firstVideo = screen.getByLabelText("first.webm") as HTMLVideoElement;
    expect(firstVideo.hasAttribute("src")).toBe(true);

    view.rerender(<VideoPreview filePath="clips/second.mp4" refreshKey={0} />);
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(firstVideo.hasAttribute("src")).toBe(false);

    const secondVideo = screen.getByLabelText("second.mp4") as HTMLVideoElement;
    view.unmount();
    expect(pauseSpy).toHaveBeenCalledTimes(2);
    expect(loadSpy).toHaveBeenCalledTimes(2);
    expect(secondVideo.hasAttribute("src")).toBe(false);
  });

  it("shows fallback card on video error, resets on retry or project/file switch, and supports desktop actions", async () => {
    const user = userEvent.setup();
    const view = renderWithProviders(<VideoPreview filePath="clips/bad.mkv" refreshKey={0} />, {
      bridge: makeBridge("desktop"),
      projectRoot: "/data/proj",
    });

    fireEvent.error(screen.getByLabelText("bad.mkv"));

    expect(screen.getByText("无法播放此视频")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "下载" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "用默认应用打开" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "下载" }));
    await waitFor(() => expect(desktopDownloadFile).toHaveBeenCalledWith("/data/proj/clips/bad.mkv"));

    await user.click(screen.getByRole("button", { name: "用默认应用打开" }));
    expect(openFileExternal).toHaveBeenCalledWith("/data/proj/clips/bad.mkv");

    currentTicket = "tkt-retry";
    await user.click(screen.getByRole("button", { name: "重试" }));
    const retriedVideo = screen.getByLabelText("bad.mkv") as HTMLVideoElement;
    expect(retriedVideo.getAttribute("src")).toContain("/__ticket/tkt-retry/");

    fireEvent.error(retriedVideo);
    expect(screen.getByText("无法播放此视频")).toBeInTheDocument();

    view.rerender(<VideoPreview filePath="clips/other.webm" refreshKey={0} />);
    expect(screen.getByLabelText("other.webm")).toBeInTheDocument();
  });

  it("resets error state in place when switching projectId with the same filePath", () => {
    const bridge = makeBridge("desktop");
    const renderForProject = (projectId: string) => (
      <I18nProvider locale="zh-CN">
        <HostBridgeProvider bridge={bridge}>
          <ProjectProvider projectId={projectId} projectRoot={`/data/${projectId}`}>
            <VideoPreview filePath="demo.webm" refreshKey={0} />
          </ProjectProvider>
        </HostBridgeProvider>
      </I18nProvider>
    );

    const view = render(renderForProject("p1"));
    fireEvent.error(screen.getByLabelText("demo.webm"));
    expect(screen.getByText("无法播放此视频")).toBeInTheDocument();

    view.rerender(renderForProject("p2"));
    expect(screen.getByLabelText("demo.webm")).toBeInTheDocument();
  });

  it("aborts in-flight browser download and resets downloading state when switching files", async () => {
    const user = userEvent.setup();
    const saveBlob = vi.fn(async (_filename: string, _blob: Blob) => {});
    let capturedSignal: AbortSignal | undefined;
    let resolveFirst!: (res: Response) => void;
    const fetchMock = vi.fn<typeof fetch>((_input, init) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>((resolve) => {
        resolveFirst = resolve;
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const view = renderWithProviders(<VideoPreview filePath="clips/first.mkv" refreshKey={0} />, {
      bridge: makeBridge("browser", saveBlob),
    });

    fireEvent.error(screen.getByLabelText("first.mkv"));
    await user.click(screen.getByRole("button", { name: "下载" }));
    expect(screen.getByRole("button", { name: "下载" })).toBeDisabled();
    expect(capturedSignal?.aborted).toBe(false);

    view.rerender(<VideoPreview filePath="clips/second.mkv" refreshKey={0} />);
    expect(capturedSignal?.aborted).toBe(true);

    resolveFirst(
      new Response(new Uint8Array([1, 2]), {
        status: 206,
        headers: { "Content-Range": "bytes 0-1/2" },
      }),
    );

    fireEvent.error(screen.getByLabelText("second.mkv"));
    expect(screen.getByRole("button", { name: "下载" })).not.toBeDisabled();
    await Promise.resolve();
    expect(saveBlob).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("downloads via ResourceClient on web surface and hides open-externally", async () => {
    const user = userEvent.setup();
    const saveBlob = vi.fn(async (_filename: string, _blob: Blob) => {});
    renderWithProviders(<VideoPreview filePath="clips/demo.mkv" refreshKey={0} />, {
      bridge: makeBridge("web", saveBlob),
    });

    fireEvent.error(screen.getByLabelText("demo.mkv"));
    expect(screen.queryByRole("button", { name: "用默认应用打开" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "下载" }));
    await waitFor(() => expect(downloadFileApi).toHaveBeenCalledWith("clips/demo.mkv"));
    await waitFor(() => expect(saveBlob).toHaveBeenCalledWith("demo.mkv", expect.any(Blob)));
  });

  it("downloads via ranged preview chunks on browser surface and reports errors with toast", async () => {
    const user = userEvent.setup();
    const saveBlob = vi.fn(async (_filename: string, _blob: Blob) => {});
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 206,
        headers: {
          "Content-Type": "video/x-matroska",
          "Content-Range": "bytes 0-3/4",
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderWithProviders(<VideoPreview filePath="clips/demo.mkv" refreshKey={0} />, {
      bridge: makeBridge("browser", saveBlob),
    });

    fireEvent.error(screen.getByLabelText("demo.mkv"));
    expect(screen.queryByRole("button", { name: "用默认应用打开" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "下载" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(saveBlob).toHaveBeenCalledWith("demo.mkv", expect.any(Blob)));
    expect(downloadFileApi).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(new Response("unavailable", { status: 503 }));
    await user.click(screen.getByRole("button", { name: "下载" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(saveBlob).toHaveBeenCalledTimes(1);
  });
});
