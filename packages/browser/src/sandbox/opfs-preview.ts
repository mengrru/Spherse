import { serverAccessPolicy, toProjectRelativePath } from "@spherse/core";
import { injectHeadScript, SDK_FILENAME, SDK_MARK } from "@spherse/sdk";
import { SDK_SOURCE } from "@spherse/sdk/source";
import { isTransientOpfsReadError, retryOnOpfsLock } from "../opfs-lock-retry.js";

export const PREVIEW_CONTENT_TYPES: Record<string, string> = {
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
};

const ALLOWED_EXTENSIONS = new Set(Object.keys(PREVIEW_CONTENT_TYPES));
const encoder = new TextEncoder();
const decoder = new TextDecoder();

interface RegistryFile {
  projects: Array<{ id: string; name: string; dirName: string; createdAt: string; lastOpened?: string }>;
}

export interface OpfsPreviewResponse {
  status: number;
  contentType: string;
  body: ArrayBuffer;
  headers: Record<string, string>;
}

export interface ReadOpfsPreviewOptions {
  range?: string | null;
  ifNoneMatch?: string | null;
  storageScopePrefix?: string;
  urlEncoded?: boolean;
}

export type PreviewSliceSelector = (meta: {
  readonly size: number;
  readonly mtime: number;
}) => "skip" | { readonly start: number; readonly end: number } | null;

export interface PreviewFileSlice {
  readonly size: number;
  readonly mtime: number;
  readonly data: ArrayBuffer | null;
}

export type PreviewFileReader = (
  canonicalRelPath: string,
  select: PreviewSliceSelector,
) => Promise<PreviewFileSlice | null>;

function defaultStorageScope(): string {
  const base = import.meta.env.BASE_URL;
  if (base === "/" || base === "" || base === "./") return "";
  return `${base.split("/").filter(Boolean).join("-")}/`;
}

let registryCache: { scope: string; data: RegistryFile } | null = null;
let registryLoad: Promise<RegistryFile | null> | null = null;

async function loadRegistry(scope: string): Promise<RegistryFile | null> {
  if (registryCache && registryCache.scope === scope) return registryCache.data;
  if (!registryLoad) {
    registryLoad = (async () => {
      try {
        const root = await navigator.storage.getDirectory();
        const segments = `${scope}spherse-registry.json`.split("/").filter((s) => s.length > 0);
        let dir = root;
        for (const segment of segments.slice(0, -1)) {
          dir = await dir.getDirectoryHandle(segment);
        }
        const handle = await dir.getFileHandle(segments[segments.length - 1]);
        const text = await retryOnOpfsLock(
          async () => {
            const file = await handle.getFile();
            return file.text();
          },
          undefined,
          isTransientOpfsReadError,
        );
        const parsed = JSON.parse(text) as RegistryFile;
        registryCache = { scope, data: parsed };
        return parsed;
      } catch {
        return null;
      } finally {
        registryLoad = null;
      }
    })();
  }
  return registryLoad;
}

export function invalidateOpfsPreviewRegistry(): void {
  registryCache = null;
  registryLoad = null;
}

async function findProjectDirName(projectId: string, scope: string): Promise<string | null> {
  const registry = await loadRegistry(scope);
  if (!registry) return null;
  const entry = registry.projects.find((project) => project.id === projectId);
  return entry?.dirName ?? null;
}

async function openProjectFileHandle(
  projectId: string,
  canonicalRelPath: string,
  scope: string,
): Promise<FileSystemFileHandle | null> {
  const dirName = await findProjectDirName(projectId, scope);
  if (!dirName) return null;
  const root = await navigator.storage.getDirectory();
  let dir: FileSystemDirectoryHandle = root;
  for (const segment of `${scope}projects/${dirName}`.split("/")) {
    if (!segment) continue;
    dir = await dir.getDirectoryHandle(segment);
  }
  const segments = canonicalRelPath.split("/").filter((segment) => segment.length > 0 && segment !== ".");
  if (segments.length === 0) return null;
  for (const segment of segments) {
    if (segment === "..") return null;
  }
  const fileName = segments[segments.length - 1];
  for (const segment of segments.slice(0, -1)) {
    dir = await dir.getDirectoryHandle(segment);
  }
  return dir.getFileHandle(fileName);
}

export function parseByteRange(rangeHeader: string, fileSize: number): { start: number; end: number } | null {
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

function encodeFreshBuffer(text: string): ArrayBuffer {
  const bytes = encoder.encode(text);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function textError(status: number, message: string): OpfsPreviewResponse {
  return {
    status,
    contentType: "text/plain; charset=utf-8",
    body: encodeFreshBuffer(message),
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  };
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
  if (decoded.startsWith("__auth/")) {
    const after = decoded.slice("__auth/".length);
    const slash = after.indexOf("/");
    decoded = slash === -1 ? "" : after.slice(slash + 1);
  } else if (decoded.startsWith("__ticket/")) {
    const after = decoded.slice("__ticket/".length);
    const slash = after.indexOf("/");
    decoded = slash === -1 ? "" : after.slice(slash + 1);
  }
  if (decoded.startsWith("__auth/") || decoded.startsWith("__ticket/")) return null;
  return decoded;
}

function hasEncodedPathSeparator(rawSegmentPath: string): boolean {
  for (const seg of rawSegmentPath.split("/")) {
    try {
      const d = decodeURIComponent(seg);
      if (d.includes("/") || d.includes("\\")) return true;
    } catch {
      return false;
    }
  }
  return false;
}

export async function servePreviewResource(
  resolveVirtualRoot: string | (() => Promise<string>),
  rawRelPath: string,
  reader: PreviewFileReader,
  options: ReadOpfsPreviewOptions = {},
): Promise<OpfsPreviewResponse> {
  const relPath = decodePreviewRelPath(rawRelPath, options.urlEncoded === true);
  if (relPath === null) {
    return textError(400, "Invalid path encoding");
  }
  if (options.urlEncoded === true && hasEncodedPathSeparator(rawRelPath)) {
    return textError(403, "Access denied");
  }

  const normalizedForSdk = relPath.replace(/\\/g, "/");
  if (normalizedForSdk.split("/").pop() === SDK_FILENAME) {
    return {
      status: 200,
      contentType: "application/javascript",
      body: encodeFreshBuffer(SDK_SOURCE),
      headers: {
        "Content-Type": "application/javascript",
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
      },
    };
  }

  const virtualRoot =
    typeof resolveVirtualRoot === "function" ? await resolveVirtualRoot() : resolveVirtualRoot;

  let canonicalPath: string;
  try {
    canonicalPath = toProjectRelativePath(virtualRoot, relPath);
    const policy = serverAccessPolicy(virtualRoot);
    policy.assertRead(canonicalPath);
  } catch {
    return textError(403, "Access denied");
  }

  const fileName = canonicalPath.split("/").pop() ?? "";
  const dotIdx = fileName.lastIndexOf(".");
  const ext = dotIdx > 0 ? fileName.slice(dotIdx + 1).toLowerCase() : "";
  if (!ext || !ALLOWED_EXTENSIONS.has(ext)) {
    return textError(403, "File type not allowed");
  }

  const isHtml = ext === "html" || ext === "htm";
  let chosenRange: { start: number; end: number } | null = null;
  let notModified = false;

  try {
    const slice = await reader(canonicalPath, (meta) => {
      chosenRange = null;
      notModified = false;
      const etag = `"${meta.size}-${meta.mtime}"`;
      if (options.ifNoneMatch && options.ifNoneMatch === etag) {
        notModified = true;
        return "skip";
      }
      if (!isHtml && options.range) {
        const range = parseByteRange(options.range, meta.size);
        if (range) {
          chosenRange = range;
          return range;
        }
      }
      return null;
    });

    if (!slice) {
      return textError(404, "Not found");
    }

    const etag = `"${slice.size}-${slice.mtime}"`;
    if (notModified || slice.data === null) {
      return {
        status: 304,
        contentType: PREVIEW_CONTENT_TYPES[ext],
        body: new ArrayBuffer(0),
        headers: {
          "Cache-Control": "no-cache",
          ETag: etag,
          "X-Content-Type-Options": "nosniff",
        },
      };
    }

    if (isHtml) {
      const source = decoder.decode(slice.data);
      const payload = injectHeadScript(source, `<script src="${SDK_FILENAME}" ${SDK_MARK}></script>`, SDK_MARK);
      return {
        status: 200,
        contentType: PREVIEW_CONTENT_TYPES[ext],
        body: encodeFreshBuffer(payload),
        headers: {
          "Content-Type": PREVIEW_CONTENT_TYPES[ext],
          "Cache-Control": "no-cache",
          ETag: etag,
          "X-Content-Type-Options": "nosniff",
        },
      };
    }

    const baseHeaders: Record<string, string> = {
      "Content-Type": PREVIEW_CONTENT_TYPES[ext],
      "Cache-Control": "no-cache",
      ETag: etag,
      "Accept-Ranges": "bytes",
      "X-Content-Type-Options": "nosniff",
    };
    if (ext === "svg") {
      baseHeaders["Content-Security-Policy"] = "sandbox";
    }

    const activeRange = chosenRange as { start: number; end: number } | null;
    if (activeRange !== null) {
      return {
        status: 206,
        contentType: PREVIEW_CONTENT_TYPES[ext],
        body: slice.data,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes ${activeRange.start}-${activeRange.end}/${slice.size}`,
          "Content-Length": String(activeRange.end - activeRange.start + 1),
        },
      };
    }

    return {
      status: 200,
      contentType: PREVIEW_CONTENT_TYPES[ext],
      body: slice.data,
      headers: baseHeaders,
    };
  } catch (err) {
    if ((err as { name?: unknown } | null)?.name === "NotFoundError") {
      return textError(404, "Not found");
    }
    return textError(503, "Resource temporarily unavailable");
  }
}

export async function readOpfsPreviewResource(
  projectId: string,
  rawRelPath: string,
  options: ReadOpfsPreviewOptions = {},
): Promise<OpfsPreviewResponse> {
  const scope = options.storageScopePrefix ?? defaultStorageScope();
  const resolveVirtualRoot = async (): Promise<string> => {
    let dirName = await findProjectDirName(projectId, scope);
    if (!dirName) {
      invalidateOpfsPreviewRegistry();
      dirName = await findProjectDirName(projectId, scope);
    }
    return `/${scope}projects/${dirName ?? `unknown-${projectId}`}`;
  };

  const reader: PreviewFileReader = async (canonicalPath, select) => {
    let fileHandle: FileSystemFileHandle | null;
    try {
      fileHandle = await openProjectFileHandle(projectId, canonicalPath, scope);
      if (!fileHandle) throw new Error("missing");
    } catch {
      invalidateOpfsPreviewRegistry();
      try {
        fileHandle = await openProjectFileHandle(projectId, canonicalPath, scope);
        if (!fileHandle) return null;
      } catch {
        return null;
      }
    }
    const handle = fileHandle;
    return retryOnOpfsLock(
      async () => {
        const file = await handle.getFile();
        const meta = { size: file.size, mtime: file.lastModified };
        const mode = select(meta);
        if (mode === "skip") {
          return { ...meta, data: null };
        }
        const data = mode
          ? await file.slice(mode.start, mode.end + 1).arrayBuffer()
          : await file.arrayBuffer();
        return { ...meta, data };
      },
      undefined,
      isTransientOpfsReadError,
    );
  };

  return servePreviewResource(resolveVirtualRoot, rawRelPath, reader, options);
}
