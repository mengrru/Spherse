import {
  exportProjectZip,
  OpfsFsPort,
  sanitizeZipRootFolderName,
  type FsPort,
  type ProjectExportMode,
} from "@spherse/core";
import { isTransientOpfsReadError, retryOnOpfsLock } from "./opfs-lock-retry.js";
import { opfsStorageScope } from "./storage-scope.js";

export const PROJECT_EXPORT_FILENAME_PREFIX = "spherse项目备份-";
const MAX_DOWNLOAD_FILENAME_UTF8_BYTES = 255;
const textEncoder = new TextEncoder();

export interface ExportProjectInfo {
  readonly name: string;
  readonly rootPath: string;
}

export interface BrowserProjectExportResult {
  readonly filename: string;
  readonly blob: Blob;
}

export function buildProjectExportFilename(
  rootFolderName: string,
  mode: ProjectExportMode = "full",
): string {
  const suffix = mode === "template" ? "-template.zip" : ".zip";
  const prefixBytes = textEncoder.encode(PROJECT_EXPORT_FILENAME_PREFIX).byteLength;
  const suffixBytes = textEncoder.encode(suffix).byteLength;
  const maxNameBytes = MAX_DOWNLOAD_FILENAME_UTF8_BYTES - prefixBytes - suffixBytes;

  let trimmed = "";
  let usedBytes = 0;
  for (const ch of rootFolderName) {
    const chBytes = textEncoder.encode(ch).byteLength;
    if (usedBytes + chBytes > maxNameBytes) break;
    trimmed += ch;
    usedBytes += chBytes;
  }
  const safeName = trimmed.replace(/[\s.]+$/, "") || "project";
  return `${PROJECT_EXPORT_FILENAME_PREFIX}${safeName}${suffix}`;
}

function resolveProjectStoreKeyPrefix(rootPath: string): string {
  if (rootPath.includes("\\") || rootPath.includes("\0")) {
    throw new Error(`Invalid project root path: ${rootPath}`);
  }
  const segments = rootPath.replace(/^\/+/, "").split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new Error(`Invalid project root path: ${rootPath}`);
  }
  const scopeSegments = opfsStorageScope().split("/").filter(Boolean);
  const expectedLength = scopeSegments.length + 2;
  if (segments.length !== expectedLength) {
    throw new Error(`Project root path is outside storage scope: ${rootPath}`);
  }
  for (let i = 0; i < scopeSegments.length; i += 1) {
    if (segments[i] !== scopeSegments[i]) {
      throw new Error(`Project root path is outside storage scope: ${rootPath}`);
    }
  }
  if (segments[scopeSegments.length] !== "projects") {
    throw new Error(`Project root path is outside projects directory: ${rootPath}`);
  }
  return segments.join("/");
}

async function assertOpfsDirectoryExists(storeKeyPrefix: string): Promise<void> {
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) {
    throw new Error("OPFS storage is unavailable in this browser context");
  }
  let dir = await navigator.storage.getDirectory();
  for (const segment of storeKeyPrefix.split("/")) {
    if (!segment) continue;
    dir = await dir.getDirectoryHandle(segment, { create: false });
  }
}

function wrapFsPortWithLockRetry(fsPort: FsPort): FsPort {
  const wrapped: FsPort = Object.create(fsPort) as FsPort;
  wrapped.readFile = (relPath) => retryOnOpfsLock(() => fsPort.readFile(relPath), undefined, isTransientOpfsReadError);
  wrapped.readBinaryFile = (relPath) =>
    retryOnOpfsLock(() => fsPort.readBinaryFile(relPath), undefined, isTransientOpfsReadError);
  wrapped.stat = (relPath) => retryOnOpfsLock(() => fsPort.stat(relPath), undefined, isTransientOpfsReadError);
  wrapped.readdir = (relPath) => retryOnOpfsLock(() => fsPort.readdir(relPath), undefined, isTransientOpfsReadError);
  return wrapped;
}

export async function exportBrowserProjectZip(
  projectId: string,
  getProjectInfo: (projectId: string) => Promise<ExportProjectInfo>,
  options?: { readonly mode?: ProjectExportMode },
): Promise<BrowserProjectExportResult> {
  const mode = options?.mode ?? "full";
  const info = await getProjectInfo(projectId);
  const storeKeyPrefix = resolveProjectStoreKeyPrefix(info.rootPath);
  await assertOpfsDirectoryExists(storeKeyPrefix);
  const fsPort = wrapFsPortWithLockRetry(
    await OpfsFsPort.open(storeKeyPrefix, { lockRetryDelaysMs: [] }),
  );
  const rootFolderName = sanitizeZipRootFolderName(info.name);
  const zipBytes = await exportProjectZip(fsPort, { rootFolderName, mode });
  const blob = new Blob([zipBytes as Uint8Array<ArrayBuffer>], { type: "application/zip" });
  return {
    filename: buildProjectExportFilename(rootFolderName, mode),
    blob,
  };
}
