import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  compressImage,
  MAX_BYTES,
  MAX_EDGE,
  QUALITY,
  QUALITY_FLOOR,
} from "./compress-image";

function makeBlob(size: number, type = "image/jpeg"): Blob {
  return new Blob([new Uint8Array(size)], { type });
}

interface FakeCtx {
  drawImage: ReturnType<typeof vi.fn>;
  getImageData: ReturnType<typeof vi.fn>;
}

interface FakeCanvas {
  width: number;
  height: number;
  getContext(): FakeCtx;
  convertToBlob: ReturnType<typeof vi.fn>;
}

function setupCanvas(
  convert: (opts: { type?: string; quality?: number }) => Blob,
  options: { alpha?: number } = {},
): {
  fakeCanvas: FakeCanvas;
  drawImage: ReturnType<typeof vi.fn>;
  convertToBlob: ReturnType<typeof vi.fn>;
} {
  const alpha = options.alpha ?? 255;
  const drawImage = vi.fn();
  const getImageData = vi.fn(() => ({
    data: new Uint8ClampedArray([255, 255, 255, alpha]),
  }));
  const convertToBlob = vi.fn(async (opts: { type?: string; quality?: number }) => convert(opts));
  class FakeCanvasImpl {
    width: number;
    height: number;
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }
    getContext() {
      return { drawImage, getImageData };
    }
    convertToBlob = convertToBlob;
  }
  const fakeCanvas = new FakeCanvasImpl(0, 0) as unknown as FakeCanvas;
  vi.stubGlobal("OffscreenCanvas", FakeCanvasImpl);
  return { fakeCanvas, drawImage, convertToBlob };
}

function stubBitmap(width: number, height: number): { width: number; height: number; close: ReturnType<typeof vi.fn> } {
  const bitmap = { width, height, close: vi.fn() };
  vi.stubGlobal("createImageBitmap", vi.fn(async () => bitmap));
  return bitmap;
}

function imageFile(type = "image/png"): File {
  return new File([new Uint8Array(4)], "photo.png", { type });
}

describe("compressImage", () => {
  beforeEach(() => {
    vi.stubGlobal("createImageBitmap", undefined);
    vi.stubGlobal("OffscreenCanvas", undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("scales down so the long edge does not exceed MAX_EDGE", async () => {
    stubBitmap(3000, 2000);
    const { drawImage } = setupCanvas(() => makeBlob(100));

    const result = await compressImage(imageFile());

    expect(Math.max(result.width, result.height)).toBe(MAX_EDGE);
    expect(result.width).toBe(MAX_EDGE);
    expect(result.height).toBe(Math.round(2000 * (MAX_EDGE / 3000)));
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, result.width, result.height);
  });

  it("keeps original dimensions when already within the edge limit", async () => {
    stubBitmap(800, 600);
    setupCanvas(() => makeBlob(100));

    const result = await compressImage(imageFile());

    expect(result.width).toBe(800);
    expect(result.height).toBe(600);
  });

  it("encodes opaque images to image/jpeg at the starting quality first", async () => {
    stubBitmap(100, 100);
    const { convertToBlob } = setupCanvas(({ type }) => makeBlob(100, type ?? "image/jpeg"), { alpha: 255 });

    const result = await compressImage(imageFile("image/png"));

    expect(result.mimeType).toBe("image/jpeg");
    expect(convertToBlob).toHaveBeenCalledTimes(1);
    expect(convertToBlob).toHaveBeenLastCalledWith({ type: "image/jpeg", quality: QUALITY });
  });

  it("preserves alpha for transparent PNG by encoding to image/webp", async () => {
    stubBitmap(100, 100);
    const { convertToBlob } = setupCanvas(({ type }) => makeBlob(100, type ?? "image/webp"), { alpha: 0 });

    const result = await compressImage(imageFile("image/png"));

    expect(result.mimeType).toBe("image/webp");
    expect(convertToBlob).toHaveBeenCalledTimes(1);
    expect(convertToBlob).toHaveBeenLastCalledWith({ type: "image/webp", quality: QUALITY });
  });

  it("falls back cleanly to image/png without retrying quality steps when browser returns PNG for webp", async () => {
    stubBitmap(100, 100);
    const { convertToBlob } = setupCanvas(() => makeBlob(MAX_BYTES + 100, "image/png"), { alpha: 128 });

    const result = await compressImage(imageFile("image/png"));

    expect(result.mimeType).toBe("image/png");
    expect(convertToBlob).toHaveBeenCalledTimes(1);
  });

  it("reduces quality until the blob fits under MAX_BYTES", async () => {
    stubBitmap(100, 100);
    const { convertToBlob } = setupCanvas(({ quality, type }) =>
      (quality ?? QUALITY) > 0.65 ? makeBlob(MAX_BYTES + 1000, type) : makeBlob(100, type),
    );

    const result = await compressImage(imageFile());

    expect(result.blob.size).toBeLessThanOrEqual(MAX_BYTES);
    expect(convertToBlob).toHaveBeenCalledTimes(3);
    const qualities = convertToBlob.mock.calls.map((c) => (c[0] as { quality: number }).quality);
    expect(qualities).toEqual([QUALITY, 0.7, 0.6]);
  });

  it("stops at the quality floor even when the blob stays too large", async () => {
    stubBitmap(100, 100);
    const { convertToBlob } = setupCanvas(({ type }) => makeBlob(MAX_BYTES + 1000, type));

    const result = await compressImage(imageFile());

    expect(convertToBlob).toHaveBeenCalledTimes(4);
    const qualities = convertToBlob.mock.calls.map((c) => (c[0] as { quality: number }).quality);
    expect(qualities[qualities.length - 1]).toBe(QUALITY_FLOOR);
    expect(result.blob.size).toBeGreaterThan(MAX_BYTES);
  });

  it("throws when the image cannot be decoded", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn(async () => {
      throw new Error("decode failed");
    }));

    await expect(compressImage(imageFile())).rejects.toThrow(/decode|image/i);
  });
});
