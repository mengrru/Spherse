export const MAX_EDGE = 1568;
export const MAX_BYTES = 1_000_000;
export const QUALITY = 0.82;
export const QUALITY_FLOOR = 0.5;

const QUALITY_STEPS = [QUALITY, 0.7, 0.6, QUALITY_FLOOR];

export type CompressedImageMime = "image/jpeg" | "image/webp" | "image/png";

export interface CompressedImage {
  blob: Blob;
  width: number;
  height: number;
  mimeType: CompressedImageMime;
}

function hasTransparency(
  ctx: OffscreenCanvasRenderingContext2D,
  width: number,
  height: number,
): boolean {
  if (typeof ctx.getImageData !== "function") return false;
  try {
    const data = ctx.getImageData(0, 0, width, height).data;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 255) return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function encodeLossy(
  canvas: OffscreenCanvas,
  targetMime: "image/jpeg" | "image/webp",
): Promise<{ blob: Blob; mimeType: CompressedImageMime }> {
  let blob: Blob;
  try {
    blob = await canvas.convertToBlob({ type: targetMime, quality: QUALITY_STEPS[0] });
  } catch {
    if (targetMime === "image/webp") {
      const png = await canvas.convertToBlob({ type: "image/png" });
      return { blob: png, mimeType: "image/png" };
    }
    throw new Error(`Failed to encode image as ${targetMime}`);
  }

  if (targetMime === "image/webp" && blob.type && blob.type !== "image/webp") {
    if (blob.type === "image/png") {
      return { blob, mimeType: "image/png" };
    }
    const png = await canvas.convertToBlob({ type: "image/png" });
    return { blob: png, mimeType: "image/png" };
  }

  let stepIndex = 0;
  while (blob.size > MAX_BYTES && stepIndex < QUALITY_STEPS.length - 1) {
    stepIndex += 1;
    blob = await canvas.convertToBlob({ type: targetMime, quality: QUALITY_STEPS[stepIndex] });
  }

  return { blob, mimeType: targetMime };
}

export async function compressImage(file: File): Promise<CompressedImage> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("Failed to decode image");
  }

  const sourceWidth = bitmap.width;
  const sourceHeight = bitmap.height;
  const longEdge = Math.max(sourceWidth, sourceHeight);
  const scale = longEdge > MAX_EDGE ? MAX_EDGE / longEdge : 1;
  const targetWidth = Math.round(sourceWidth * scale);
  const targetHeight = Math.round(sourceHeight * scale);

  const canvas = new OffscreenCanvas(targetWidth, targetHeight);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Failed to acquire canvas 2d context");
  ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
  bitmap.close?.();

  const sourceIsJpeg = file.type.toLowerCase() === "image/jpeg" || file.type.toLowerCase() === "image/jpg";
  const preserveAlpha = !sourceIsJpeg && hasTransparency(ctx, targetWidth, targetHeight);
  const targetMime = preserveAlpha ? "image/webp" : "image/jpeg";
  const { blob, mimeType } = await encodeLossy(canvas, targetMime);

  return { blob, width: targetWidth, height: targetHeight, mimeType };
}
