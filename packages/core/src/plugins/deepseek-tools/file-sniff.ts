import { IMAGE_MIME_TO_EXT, sniffImageMime } from "../../utils/image-mime.js";
import { extname } from "../../utils/paths.js";

export type OcrExtension =
  | "pdf"
  | "doc"
  | "docx"
  | "ppt"
  | "pptx"
  | "png"
  | "jpg"
  | "jpeg"
  | "webp"
  | "gif"
  | "bmp"
  | "tif"
  | "tiff";

export const OCR_ALLOWED_EXTENSIONS: ReadonlySet<string> = new Set<OcrExtension>([
  "pdf",
  "doc",
  "docx",
  "ppt",
  "pptx",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "bmp",
  "tif",
  "tiff",
]);

function startsWithBytes(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.byteLength < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] !== prefix[i]) return false;
  }
  return true;
}

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] as const;
const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04] as const;
const BMP_MAGIC = [0x42, 0x4d] as const;
const TIFF_LE_MAGIC = [0x49, 0x49, 0x2a, 0x00] as const;
const TIFF_BE_MAGIC = [0x4d, 0x4d, 0x00, 0x2a] as const;

export function resolveOcrExtension(canonicalRelPath: string): OcrExtension | null {
  const raw = extname(canonicalRelPath).slice(1).toLowerCase();
  if (!OCR_ALLOWED_EXTENSIONS.has(raw)) return null;
  return raw as OcrExtension;
}

export function validateOcrFileMagic(ext: OcrExtension, bytes: Uint8Array): string | null {
  switch (ext) {
    case "pdf":
      return startsWithBytes(bytes, PDF_MAGIC) ? "application/pdf" : null;
    case "doc":
      return startsWithBytes(bytes, OLE2_MAGIC) ? "application/msword" : null;
    case "ppt":
      return startsWithBytes(bytes, OLE2_MAGIC) ? "application/vnd.ms-powerpoint" : null;
    case "docx":
      return startsWithBytes(bytes, ZIP_MAGIC)
        ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        : null;
    case "pptx":
      return startsWithBytes(bytes, ZIP_MAGIC)
        ? "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        : null;
    case "png":
    case "jpg":
    case "jpeg":
    case "webp":
    case "gif":
      return sniffImageMime(bytes);
    case "bmp":
      return startsWithBytes(bytes, BMP_MAGIC) ? "image/bmp" : null;
    case "tif":
    case "tiff":
      return startsWithBytes(bytes, TIFF_LE_MAGIC) || startsWithBytes(bytes, TIFF_BE_MAGIC)
        ? "image/tiff"
        : null;
  }
}

export function safeOcrUploadFilename(ext: OcrExtension, detectedMime?: string): string {
  if (detectedMime && Object.hasOwn(IMAGE_MIME_TO_EXT, detectedMime)) {
    return `document.${IMAGE_MIME_TO_EXT[detectedMime as keyof typeof IMAGE_MIME_TO_EXT]}`;
  }
  return `document.${ext}`;
}
