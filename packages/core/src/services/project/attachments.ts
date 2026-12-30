import { PROJECT_META_DIR } from "../../types.js";
import { ValidationError } from "../../errors.js";
import { sniffImageMime, IMAGE_MIME_TO_EXT, type SniffedImageMime } from "../../utils/image-mime.js";
import { randomBytes } from "../../utils/random.js";

export const ATTACHMENTS_DIR = `${PROJECT_META_DIR}/attachments`;
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_FILE_ATTACHMENT_BYTES = 100 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;

export type AttachmentKind = "image" | "file";
export type AttachmentImageMime = Extract<SniffedImageMime, "image/png" | "image/jpeg" | "image/webp">;

export const ALLOWED_ATTACHMENT_IMAGE_MIMES = new Set<string>(["image/png", "image/jpeg", "image/webp"]);

const MAX_DISPLAY_NAME_UTF16_UNITS = 200;
const SAFE_EXTENSION_RE = /^[a-z0-9]{1,16}$/i;
const VALID_MIME_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/;

const EXT_TO_MIME: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  jsonl: "application/x-ndjson",
  yaml: "application/yaml",
  yml: "application/yaml",
  xml: "application/xml",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "application/javascript",
  mjs: "application/javascript",
  ts: "text/typescript",
  tsx: "text/typescript",
  jsx: "text/javascript",
  py: "text/x-python",
  go: "text/x-go",
  rs: "text/x-rust",
  java: "text/x-java",
  sh: "application/x-sh",
  sql: "application/sql",
  zip: "application/zip",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  tif: "image/tiff",
  tiff: "image/tiff",
  svg: "image/svg+xml",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  opus: "audio/opus",
  mp4: "video/mp4",
};

export type SavedAttachmentResult =
  | {
      readonly type: "image";
      readonly path: string;
      readonly mimeType: AttachmentImageMime;
      readonly bytes: number;
    }
  | {
      readonly type: "file";
      readonly path: string;
      readonly mimeType: string;
      readonly name: string;
      readonly bytes: number;
    };

export interface SaveAttachmentOptions {
  readonly kind?: AttachmentKind;
  readonly filename?: string;
}

export function isAttachmentFileRelPath(canonicalRel: string): boolean {
  const prefix = `${ATTACHMENTS_DIR}/`;
  return canonicalRel.startsWith(prefix) && canonicalRel.length > prefix.length;
}

function stripUnsafeNameChars(input: string): string {
  let out = "";
  for (const ch of input) {
    const code = ch.codePointAt(0)!;
    if (code < 0x20 || code === 0x7f) continue;
    if ((code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)) continue;
    out += ch;
  }
  return out;
}

function truncateByUtf16Units(input: string, maxUnits: number): string {
  let out = "";
  let units = 0;
  for (const ch of input) {
    if (units + ch.length > maxUnits) break;
    out += ch;
    units += ch.length;
  }
  return out;
}

export function sanitizeFileAttachmentName(rawFilename: string | undefined): {
  readonly displayName: string;
  readonly ext: string | undefined;
} {
  if (!rawFilename) {
    return { displayName: "file", ext: undefined };
  }
  const normalizedSeparators = rawFilename.replace(/\\/g, "/");
  const lastSegment = normalizedSeparators.split("/").pop() ?? "";
  const cleaned = stripUnsafeNameChars(lastSegment).replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return { displayName: "file", ext: undefined };
  }

  const dotIdx = cleaned.lastIndexOf(".");
  let ext: string | undefined;
  let stem = cleaned;
  if (dotIdx > 0 && dotIdx < cleaned.length - 1) {
    const candidateExt = cleaned.slice(dotIdx + 1);
    if (SAFE_EXTENSION_RE.test(candidateExt)) {
      ext = candidateExt.toLowerCase();
      stem = cleaned.slice(0, dotIdx);
    }
  }

  if (cleaned.length <= MAX_DISPLAY_NAME_UTF16_UNITS) {
    return { displayName: cleaned, ext };
  }

  if (ext) {
    const suffix = `.${ext}`;
    const stemLimit = Math.max(1, MAX_DISPLAY_NAME_UTF16_UNITS - suffix.length);
    const truncatedStem = truncateByUtf16Units(stem, stemLimit).trim() || "file";
    return { displayName: `${truncatedStem}${suffix}`, ext };
  }

  return {
    displayName: truncateByUtf16Units(cleaned, MAX_DISPLAY_NAME_UTF16_UNITS).trim() || "file",
    ext: undefined,
  };
}

function normalizeDeclaredMime(declared: string | undefined): string | undefined {
  if (!declared) return undefined;
  const normalized = declared.split(";")[0]?.trim().toLowerCase();
  if (!normalized || normalized === "application/octet-stream") return undefined;
  return normalized;
}

export function resolveFileAttachmentMime(
  declaredMimeType: string | undefined,
  ext: string | undefined,
): string {
  const normalized = normalizeDeclaredMime(declaredMimeType);
  if (normalized && VALID_MIME_RE.test(normalized)) {
    return normalized;
  }
  if (ext && Object.hasOwn(EXT_TO_MIME, ext)) {
    return EXT_TO_MIME[ext];
  }
  return "application/octet-stream";
}

export function validateAttachmentBytes(
  data: Uint8Array,
  declaredMimeType?: string,
): AttachmentImageMime {
  if (data.byteLength <= 0) {
    throw new ValidationError("Missing file");
  }
  if (data.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new ValidationError("File too large");
  }
  const declared = normalizeDeclaredMime(declaredMimeType);
  if (declared && !ALLOWED_ATTACHMENT_IMAGE_MIMES.has(declared)) {
    throw new ValidationError("Unsupported media type");
  }
  const sniffed = sniffImageMime(data);
  if (!sniffed || !ALLOWED_ATTACHMENT_IMAGE_MIMES.has(sniffed)) {
    throw new ValidationError("Unsupported media type");
  }
  if (declared && declared !== sniffed) {
    throw new ValidationError("Unsupported media type");
  }
  return sniffed as AttachmentImageMime;
}

export function validateFileAttachmentBytes(data: Uint8Array): void {
  if (data.byteLength <= 0) {
    throw new ValidationError("Missing file");
  }
  if (data.byteLength > MAX_FILE_ATTACHMENT_BYTES) {
    throw new ValidationError("File too large");
  }
}

export function buildAttachmentRelPath(mimeType: AttachmentImageMime): string {
  const ext = IMAGE_MIME_TO_EXT[mimeType];
  const hex = Array.from(randomBytes(4), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${ATTACHMENTS_DIR}/${Date.now()}-${hex}.${ext}`;
}

export function buildFileAttachmentRelPath(ext: string | undefined): string {
  const hex = Array.from(randomBytes(4), (b) => b.toString(16).padStart(2, "0")).join("");
  return ext ? `${ATTACHMENTS_DIR}/${Date.now()}-${hex}.${ext}` : `${ATTACHMENTS_DIR}/${Date.now()}-${hex}`;
}
