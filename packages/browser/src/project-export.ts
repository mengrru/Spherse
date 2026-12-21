import {
  exportProjectZip,
  sanitizeZipRootFolderName,
  type FsPort,
  type ProjectExportMode,
} from "@spherse/core";

export const PROJECT_EXPORT_FILENAME_PREFIX = "spherse项目备份-";
const MAX_DOWNLOAD_FILENAME_UTF8_BYTES = 255;
const textEncoder = new TextEncoder();

export interface BrowserProjectExportResult {
  readonly filename: string;
  readonly blob: Blob;
}

export interface ExportProjectZipBytesResult {
  readonly filename: string;
  readonly bytes: Uint8Array;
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

export function toStandaloneArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function exportProjectZipBytes(
  fsPort: FsPort,
  projectName: string,
  options?: { readonly mode?: ProjectExportMode },
): Promise<ExportProjectZipBytesResult> {
  const mode = options?.mode ?? "full";
  const rootFolderName = sanitizeZipRootFolderName(projectName);
  const bytes = await exportProjectZip(fsPort, { rootFolderName, mode });
  return {
    filename: buildProjectExportFilename(rootFolderName, mode),
    bytes,
  };
}
