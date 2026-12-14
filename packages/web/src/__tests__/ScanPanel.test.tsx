import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { I18nProvider } from "@spherse/i18n/react";
import type { ConnectPayload } from "@spherse/app/connect-payload";
import { ScanPanel } from "../pages/connect/ScanPanel";
import * as qrDecode from "../pages/connect/qr-decode";

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

function renderScanPanel(opts?: {
  onDetected?: (conn: ConnectPayload) => void;
  onSwitchToManual?: () => void;
  onBack?: () => void;
}) {
  const onDetected = opts?.onDetected ?? vi.fn();
  const onSwitchToManual = opts?.onSwitchToManual ?? vi.fn();
  const onBack = opts?.onBack ?? vi.fn();

  const view = render(
    <I18nProvider locale="zh-CN">
      <ScanPanel
        onDetected={onDetected}
        onSwitchToManual={onSwitchToManual}
        onBack={onBack}
      />
    </I18nProvider>,
  );
  return { ...view, onDetected, onSwitchToManual, onBack };
}

describe("ScanPanel", () => {
  const originalMediaDevices = navigator.mediaDevices;

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: undefined,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: originalMediaDevices,
    });
  });

  it("renders unavailable fallback UI when mediaDevices is missing and allows switching to manual", async () => {
    const user = userEvent.setup();
    const { onSwitchToManual, onBack } = renderScanPanel();

    expect(await screen.findByText("当前设备不支持扫码，请改用手动输入")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "手动输入" }));
    expect(onSwitchToManual).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("shows permission denied error when getUserMedia rejects with NotAllowedError", async () => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockRejectedValue(new DOMException("denied", "NotAllowedError")),
      },
    });

    renderScanPanel();
    expect(await screen.findByText("无法访问摄像头，请改用手动输入")).toBeInTheDocument();
  });

  it("stops media tracks if unmounted while getUserMedia is still pending", async () => {
    const stop = vi.fn();
    let resolveStream!: (stream: MediaStream) => void;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn(
          () =>
            new Promise<MediaStream>((resolve) => {
              resolveStream = resolve;
            }),
        ),
      },
    });

    const { unmount } = renderScanPanel();
    unmount();

    resolveStream({ getTracks: () => [{ stop }] } as unknown as MediaStream);
    await waitFor(() => {
      expect(stop).toHaveBeenCalledTimes(1);
    });
  });

  it("scans frames, rejects insecure http QR without locking scanner, then detects valid QR once and stops tracks on unmount", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const stop = vi.fn();
    const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue(stream),
      },
    });

    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const detector = { detect: vi.fn() };
    vi.spyOn(qrDecode, "getQrDetector").mockReturnValue(detector);
    const detectSpy = vi
      .spyOn(qrDecode, "detectWithDetector")
      .mockResolvedValueOnce("https://spherse.mengru.work/web/#/?base=http://evil.com&token=tok")
      .mockResolvedValueOnce(
        "https://spherse.mengru.work/web/#/?base=https://ok.example.com/&token=tok-1&targetPath=/project/p1",
      );

    const { container, unmount, onDetected } = renderScanPanel();
    const video = container.querySelector("video")!;
    Object.defineProperty(video, "readyState", { configurable: true, value: 4 });
    Object.defineProperty(video, "HAVE_CURRENT_DATA", { configurable: true, value: 2 });
    Object.defineProperty(video, "videoWidth", { configurable: true, value: 640 });
    Object.defineProperty(video, "videoHeight", { configurable: true, value: 480 });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(qrDecode.SCAN_FALLBACK_INTERVAL_MS);
    });
    await waitFor(() => {
      expect(screen.getByText(/仅本地地址/)).toBeInTheDocument();
    });
    expect(onDetected).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(qrDecode.SCAN_FALLBACK_INTERVAL_MS);
    });
    await waitFor(() => {
      expect(onDetected).toHaveBeenCalledTimes(1);
    });
    expect(onDetected).toHaveBeenCalledWith({
      baseUrl: "https://ok.example.com",
      token: "tok-1",
      targetPath: "/project/p1",
    });
    expect(detectSpy).toHaveBeenCalledTimes(2);

    unmount();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("decodes QR from uploaded image file and surfaces errors for invalid/insecure payloads", async () => {
    const decodeSpy = vi.spyOn(qrDecode, "decodeImageFile");
    const { container, onDetected } = renderScanPanel();

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).not.toBeNull();

    decodeSpy.mockResolvedValueOnce("https://spherse.mengru.work/web/#/?base=http://192.168.1.5&token=tok");
    fireEvent.change(fileInput, {
      target: { files: [new File(["bad"], "bad.png", { type: "image/png" })] },
    });
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("仅本地地址"));
    });
    expect(onDetected).not.toHaveBeenCalled();

    decodeSpy.mockResolvedValueOnce(null);
    fireEvent.change(fileInput, {
      target: { files: [new File(["empty"], "empty.png", { type: "image/png" })] },
    });
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("无效的二维码"));
    });

    decodeSpy.mockResolvedValueOnce(
      "https://spherse.mengru.work/web/#/?base=https://good.example.com&token=tok-2&targetPath=//evil.com",
    );
    fireEvent.change(fileInput, {
      target: { files: [new File(["good"], "good.png", { type: "image/png" })] },
    });
    await waitFor(() => {
      expect(onDetected).toHaveBeenCalledWith({
        baseUrl: "https://good.example.com",
        token: "tok-2",
      });
    });
  });

  it("ignores getUserMedia rejection and pending image decode after unmount", async () => {
    let rejectMedia!: (err: Error) => void;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn(
          () =>
            new Promise<MediaStream>((_resolve, reject) => {
              rejectMedia = reject;
            }),
        ),
      },
    });

    const { unmount } = renderScanPanel();
    unmount();
    rejectMedia(new DOMException("denied", "NotAllowedError"));
    await Promise.resolve();

    let resolveDecode!: (value: string | null) => void;
    vi.spyOn(qrDecode, "decodeImageFile").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDecode = resolve;
        }),
    );
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: undefined,
    });

    const { container, unmount: unmount2, onDetected } = renderScanPanel();
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, {
      target: { files: [new File(["img"], "late.png", { type: "image/png" })] },
    });
    unmount2();
    resolveDecode("https://spherse.mengru.work/web/#/?base=https://late.example.com&token=tok");
    await Promise.resolve();
    expect(onDetected).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("uses requestVideoFrameCallback when available and cancels it on unmount", async () => {
    const stop = vi.fn();
    const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue(stream),
      },
    });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();

    const cancelVideoFrameCallback = vi.fn();
    const requestVideoFrameCallback = vi.fn(() => 42);
    Object.defineProperty(HTMLVideoElement.prototype, "requestVideoFrameCallback", {
      configurable: true,
      value: requestVideoFrameCallback,
    });
    Object.defineProperty(HTMLVideoElement.prototype, "cancelVideoFrameCallback", {
      configurable: true,
      value: cancelVideoFrameCallback,
    });

    try {
      const { unmount } = renderScanPanel();
      await waitFor(() => {
        expect(requestVideoFrameCallback).toHaveBeenCalledTimes(1);
      });
      unmount();
      expect(cancelVideoFrameCallback).toHaveBeenCalledWith(42);
      expect(stop).toHaveBeenCalledTimes(1);
    } finally {
      delete (HTMLVideoElement.prototype as unknown as Record<string, unknown>)
        .requestVideoFrameCallback;
      delete (HTMLVideoElement.prototype as unknown as Record<string, unknown>)
        .cancelVideoFrameCallback;
    }
  });
});
