import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const jsQrMock = vi.fn();

vi.mock("jsqr", () => ({
  default: (...args: unknown[]) => jsQrMock(...args),
}));

describe("qr-decode", () => {
  const originalCreateImageBitmap = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");

  beforeEach(() => {
    vi.resetModules();
    jsQrMock.mockReset();
    delete (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalCreateImageBitmap) {
      Object.defineProperty(globalThis, "createImageBitmap", originalCreateImageBitmap);
    } else {
      delete (globalThis as unknown as Record<string, unknown>).createImageBitmap;
    }
    delete (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector;
  });

  it("caches BarcodeDetector instance and degrades to null when unavailable or constructor throws", async () => {
    const mod1 = await import("../pages/connect/qr-decode");
    expect(mod1.getQrDetector()).toBeNull();

    vi.resetModules();
    const detect = vi.fn();
    const ctorSpy = vi.fn(function (this: { detect: typeof detect }) {
      this.detect = detect;
    });
    (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector = ctorSpy;

    const mod2 = await import("../pages/connect/qr-decode");
    const first = mod2.getQrDetector();
    const second = mod2.getQrDetector();
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(ctorSpy).toHaveBeenCalledTimes(1);
    expect(ctorSpy).toHaveBeenCalledWith({ formats: ["qr_code"] });

    vi.resetModules();
    (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector = function () {
      throw new Error("unsupported format");
    };
    const mod3 = await import("../pages/connect/qr-decode");
    expect(mod3.getQrDetector()).toBeNull();
  });

  it("extracts first non-empty rawValue in detectWithDetector and returns null on rejection", async () => {
    const { detectWithDetector } = await import("../pages/connect/qr-decode");
    const source = {} as CanvasImageSource;

    expect(
      await detectWithDetector(
        { detect: async () => [{ rawValue: "" }, { rawValue: "https://ok" }] },
        source,
      ),
    ).toBe("https://ok");

    expect(await detectWithDetector({ detect: async () => [] }, source)).toBeNull();
    expect(
      await detectWithDetector({ detect: async () => { throw new Error("fail"); } }, source),
    ).toBeNull();
  });

  it("scales canvas proportionally in drawScaled and returns null when 2d context is missing", async () => {
    const { drawScaled } = await import("../pages/connect/qr-decode");
    const drawImage = vi.fn();
    const mockImageData = { data: new Uint8ClampedArray(4), width: 1, height: 1 } as ImageData;
    const getImageData = vi.fn(() => mockImageData);

    const canvas = document.createElement("canvas");
    vi.spyOn(canvas, "getContext").mockReturnValue({
      drawImage,
      getImageData,
    } as unknown as CanvasRenderingContext2D);

    const scaled = drawScaled({} as CanvasImageSource, 1920, 1080, 960, canvas);
    expect(scaled).toEqual({ canvas, imageData: mockImageData });
    expect(canvas.width).toBe(960);
    expect(canvas.height).toBe(540);
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 960, 540);

    const unscaled = drawScaled({} as CanvasImageSource, 400, 300, 960, canvas);
    expect(unscaled).not.toBeNull();
    expect(canvas.width).toBe(400);
    expect(canvas.height).toBe(300);

    const brokenCanvas = document.createElement("canvas");
    vi.spyOn(brokenCanvas, "getContext").mockReturnValue(null);
    expect(drawScaled({} as CanvasImageSource, 400, 300, 960, brokenCanvas)).toBeNull();
  });

  it("decodes imageData via jsQrFromImageData with attemptBoth inversion", async () => {
    const { jsQrFromImageData } = await import("../pages/connect/qr-decode");
    const imageData = {
      data: new Uint8ClampedArray([1, 2, 3, 4]),
      width: 2,
      height: 2,
    } as ImageData;

    jsQrMock.mockReturnValueOnce({ data: "decoded-payload" });
    expect(await jsQrFromImageData(imageData)).toBe("decoded-payload");
    expect(jsQrMock).toHaveBeenCalledWith(imageData.data, 2, 2, {
      inversionAttempts: "attemptBoth",
    });

    jsQrMock.mockReturnValueOnce(null);
    expect(await jsQrFromImageData(imageData)).toBeNull();
  });

  it("recovers jsQrPromise cache when dynamic import fails once and succeeds on retry", async () => {
    vi.resetModules();
    let shouldFail = true;
    vi.doMock("jsqr", () => {
      if (shouldFail) {
        shouldFail = false;
        throw new Error("chunk load error");
      }
      return { default: (...args: unknown[]) => jsQrMock(...args) };
    });

    try {
      const { jsQrFromImageData } = await import("../pages/connect/qr-decode");
      const imageData = {
        data: new Uint8ClampedArray([1, 2, 3, 4]),
        width: 2,
        height: 2,
      } as ImageData;

      await expect(jsQrFromImageData(imageData)).rejects.toThrow();

      jsQrMock.mockReturnValueOnce({ data: "recovered-qr" });
      expect(await jsQrFromImageData(imageData)).toBe("recovered-qr");
    } finally {
      vi.doMock("jsqr", () => ({
        default: (...args: unknown[]) => jsQrMock(...args),
      }));
    }
  });

  it("retries full resolution in decodeImageFile and always closes ImageBitmap in finally", async () => {
    const { decodeImageFile } = await import("../pages/connect/qr-decode");
    const close = vi.fn();
    Object.defineProperty(globalThis, "createImageBitmap", {
      configurable: true,
      value: vi.fn(async () => ({ width: 2000, height: 1500, close })),
    });

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
      getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(4),
        width: w,
        height: h,
      })),
    } as unknown as CanvasRenderingContext2D);

    jsQrMock
      .mockReturnValueOnce(null)
      .mockReturnValueOnce({ data: "https://spherse.mengru.work/web/#/?base=https://a.com&token=t" });

    const file = new File(["img"], "qr.png", { type: "image/png" });
    const decoded = await decodeImageFile(file);
    expect(decoded).toBe("https://spherse.mengru.work/web/#/?base=https://a.com&token=t");
    expect(jsQrMock).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);

    close.mockClear();
    jsQrMock.mockImplementationOnce(() => {
      throw new Error("decode crash");
    });
    await expect(decodeImageFile(file)).rejects.toThrow("decode crash");
    expect(close).toHaveBeenCalledTimes(1);
  });
});
