import { injectHeadScript } from "./inject-head-script.js";
import { SDK_FILENAME, SDK_MARK } from "./meta.js";

export const PREVIEW_CONTENT_TYPES = {
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "application/javascript",
  json: "application/json",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  webp: "image/webp",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  eot: "application/vnd.ms-fontobject",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  flac: "audio/flac",
  m4a: "audio/mp4",
  aac: "audio/aac",
  opus: "audio/opus",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  ogv: "video/ogg",
  avi: "video/x-msvideo",
  mkv: "video/x-matroska",
} as const satisfies Record<string, string>;

export type PreviewExtension = keyof typeof PREVIEW_CONTENT_TYPES;

const PREVIEW_HTML_SANDBOX_CSP = "sandbox allow-scripts allow-forms";
const PREVIEW_SVG_SANDBOX_CSP = "sandbox";
export const PREVIEW_MAX_HTML_BYTES = 10 * 1024 * 1024;

export interface PreviewByteRange {
  readonly start: number;
  readonly end: number;
}

export interface PreviewContentRange extends PreviewByteRange {
  readonly totalSize: number;
}

export function resolvePreviewExtension(filePath: string): PreviewExtension | null {
  const fileName = filePath.replace(/\\/g, "/").split("/").pop() ?? "";
  const dotIdx = fileName.lastIndexOf(".");
  if (dotIdx <= 0) return null;
  const ext = fileName.slice(dotIdx + 1).toLowerCase();
  if (!Object.hasOwn(PREVIEW_CONTENT_TYPES, ext)) return null;
  return ext as PreviewExtension;
}

export function isPreviewHtmlExtension(ext: PreviewExtension): boolean {
  return ext === "html" || ext === "htm";
}

export function isAttachmentPreviewExtension(ext: PreviewExtension): boolean {
  return ext === "png" || ext === "jpg" || ext === "jpeg" || ext === "webp";
}

export function isAttachmentPreviewPath(canonicalPath: string): boolean {
  const parts = canonicalPath.split("/");
  return (
    parts.length >= 2 &&
    parts[0].toLowerCase() === ".spherse" &&
    parts[1].toLowerCase() === "attachments"
  );
}

export function isPreviewSdkRequest(relPath: string): boolean {
  return relPath.replace(/\\/g, "/").split("/").pop() === SDK_FILENAME;
}

export function injectPreviewSdk(html: string): string {
  return injectHeadScript(
    html,
    `<script src="${SDK_FILENAME}" ${SDK_MARK}></script>`,
    SDK_MARK,
  );
}

export function parseByteRange(rangeHeader: string, fileSize: number): PreviewByteRange | null {
  if (!Number.isSafeInteger(fileSize) || fileSize <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
  if (!match) return null;
  const [, startStr, endStr] = match;
  let start: number;
  let end: number;
  if (startStr && endStr) {
    start = parseInt(startStr, 10);
    end = parseInt(endStr, 10);
  } else if (startStr) {
    start = parseInt(startStr, 10);
    end = fileSize - 1;
  } else if (endStr) {
    const suffix = parseInt(endStr, 10);
    start = Math.max(0, fileSize - suffix);
    end = fileSize - 1;
  } else {
    return null;
  }
  if (start > end || start < 0 || start >= fileSize) return null;
  return { start, end: Math.min(end, fileSize - 1) };
}

export function formatPreviewEtag(size: number, mtime: number): string {
  return `"${size}-${mtime}"`;
}

export function isPreviewNotModified(
  ifNoneMatch: string | readonly string[] | null | undefined,
  etag: string,
): boolean {
  if (!ifNoneMatch) return false;
  if (typeof ifNoneMatch === "string") return ifNoneMatch === etag;
  return ifNoneMatch.includes(etag);
}

export function decodePreviewRelPath(rawSegmentPath: string, urlEncoded = false): string | null {
  let decoded: string;
  if (urlEncoded) {
    try {
      decoded = decodeURIComponent(rawSegmentPath);
    } catch {
      return null;
    }
  } else {
    decoded = rawSegmentPath;
  }
  if (decoded.startsWith("__ticket/")) {
    const after = decoded.slice("__ticket/".length);
    const slash = after.indexOf("/");
    decoded = slash === -1 ? "" : after.slice(slash + 1);
  }
  if (decoded.startsWith("__ticket/")) return null;
  return decoded;
}

export function hasEncodedPathSeparator(rawSegmentPath: string): boolean {
  for (const seg of rawSegmentPath.split("/")) {
    try {
      const d = decodeURIComponent(seg);
      if (d.includes("/") || d.includes("\\")) return true;
    } catch {
      continue;
    }
  }
  return false;
}

export function buildPreviewSdkHeaders(): Record<string, string> {
  return {
    "Content-Type": "application/javascript",
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  };
}

export function buildPreviewNotModifiedHeaders(etag: string): Record<string, string> {
  return {
    "Cache-Control": "no-cache",
    ETag: etag,
    "X-Content-Type-Options": "nosniff",
  };
}

export function buildPreviewHtmlHeaders(
  ext: PreviewExtension,
  etag: string,
  options?: { readonly sandboxCsp?: boolean },
): Record<string, string> {
  return {
    "Content-Type": PREVIEW_CONTENT_TYPES[ext],
    "Cache-Control": "no-cache",
    ETag: etag,
    "X-Content-Type-Options": "nosniff",
    ...(options?.sandboxCsp ? { "Content-Security-Policy": PREVIEW_HTML_SANDBOX_CSP } : {}),
  };
}

export function buildPreviewAssetHeaders(
  ext: PreviewExtension,
  etag: string,
  range?: PreviewContentRange,
  contentLength?: number,
): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": PREVIEW_CONTENT_TYPES[ext],
    "Cache-Control": "no-cache",
    ETag: etag,
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
  };
  if (ext === "svg") {
    headers["Content-Security-Policy"] = PREVIEW_SVG_SANDBOX_CSP;
  }
  if (range) {
    headers["Content-Range"] = `bytes ${range.start}-${range.end}/${range.totalSize}`;
    headers["Content-Length"] = String(range.end - range.start + 1);
  } else if (contentLength !== undefined && Number.isSafeInteger(contentLength) && contentLength >= 0) {
    headers["Content-Length"] = String(contentLength);
  }
  return headers;
}
