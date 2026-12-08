import { exportProjectZip, OpfsFsPort, sanitizeZipRootFolderName } from "@spherse/core";
import { opfsStorageScope } from "./storage-scope.js";

export interface ExportProjectInfo {
  readonly name: string;
  readonly rootPath: string;
}

export interface BrowserProjectExportResult {
  readonly filename: string;
  readonly blob: Blob;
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

export async function exportBrowserProjectZip(
  projectId: string,
  getProjectInfo: (projectId: string) => Promise<ExportProjectInfo>,
): Promise<BrowserProjectExportResult> {
  const info = await getProjectInfo(projectId);
  const storeKeyPrefix = resolveProjectStoreKeyPrefix(info.rootPath);
  await assertOpfsDirectoryExists(storeKeyPrefix);
  const fsPort = await OpfsFsPort.open(storeKeyPrefix);
  const rootFolderName = sanitizeZipRootFolderName(info.name);
  const zipBytes = await exportProjectZip(fsPort, { rootFolderName });
  const blob = new Blob([zipBytes as Uint8Array<ArrayBuffer>], { type: "application/zip" });
  return {
    filename: `${rootFolderName}.zip`,
    blob,
  };
}
