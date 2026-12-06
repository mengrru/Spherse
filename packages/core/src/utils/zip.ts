import { Unzip, UnzipInflate, type UnzipFile } from "fflate";
import { dirname, join } from "./paths.js";
import { ValidationError } from "../errors.js";
import type { FsPort } from "../store/fs-port.js";

const PUSH_CHUNK_BYTES = 16 * 1024;
const EOCD_SIGNATURE = 0x06054b50;
const EOCD_MIN_BYTES = 22;
const EOCD_MAX_COMMENT = 65_535;
const INVALID_FOLDER_NAME_RE = /[/\\:]/;
const DRIVE_PREFIX_RE = /^[a-zA-Z]:/;
const NOOP = () => {};

function readEocdEntryCount(zipBytes: Uint8Array, limits: ZipExtractLimits, label: string): number {
  if (zipBytes.byteLength < EOCD_MIN_BYTES) {
    throw new ValidationError(`${label} package is truncated or corrupted`);
  }
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const minOffset = Math.max(0, zipBytes.byteLength - EOCD_MIN_BYTES - EOCD_MAX_COMMENT);
  for (let offset = zipBytes.byteLength - EOCD_MIN_BYTES; offset >= minOffset; offset -= 1) {
    if (view.getUint32(offset, true) !== EOCD_SIGNATURE) continue;
    const commentLen = view.getUint16(offset + 20, true);
    if (offset + EOCD_MIN_BYTES + commentLen !== zipBytes.byteLength) continue;
    const totalEntries = view.getUint16(offset + 10, true);
    const cdSize = view.getUint32(offset + 12, true);
    const cdOffset = view.getUint32(offset + 16, true);
    if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      throw new ValidationError(`${label} package exceeds entry limit (${limits.maxEntries})`);
    }
    if (cdOffset + cdSize > offset) {
      throw new ValidationError(`${label} package is truncated or corrupted`);
    }
    if (totalEntries > limits.maxEntries) {
      throw new ValidationError(`${label} package exceeds entry limit (${limits.maxEntries})`);
    }
    return totalEntries;
  }
  throw new ValidationError(`${label} package is truncated or corrupted`);
}

export interface ZipExtractLimits {
  readonly maxZipBytes: number;
  readonly maxEntries: number;
  readonly maxEntryBytes: number;
  readonly maxTotalBytes: number;
}

export const SKILL_ZIP_LIMITS: ZipExtractLimits = {
  maxZipBytes: 50 * 1024 * 1024,
  maxEntries: 500,
  maxEntryBytes: 20 * 1024 * 1024,
  maxTotalBytes: 100 * 1024 * 1024,
};

export const PROJECT_ZIP_LIMITS: ZipExtractLimits = {
  maxZipBytes: 100 * 1024 * 1024,
  maxEntries: 5000,
  maxEntryBytes: 50 * 1024 * 1024,
  maxTotalBytes: 250 * 1024 * 1024,
};

export interface SafeZipFileEntry {
  readonly relPath: string;
  readonly data: Uint8Array;
}

export interface SafeZipArchive {
  readonly folderName: string;
  readonly dirs: readonly string[];
  readonly files: readonly SafeZipFileEntry[];
}

export interface ParseSingleRootZipOptions {
  readonly label: string;
  readonly skipEntry?: (relPath: string) => boolean;
}

function assertValidArchiveFolderName(name: string, label: string): void {
  const trimmed = name.trim();
  if (!trimmed || name !== trimmed) {
    throw new ValidationError(`${label} folder name is invalid`);
  }
  if (INVALID_FOLDER_NAME_RE.test(name)) {
    throw new ValidationError(`${label} folder name must not contain '/', '\\', or ':'`);
  }
  if (name.startsWith(".")) {
    throw new ValidationError(`${label} folder name must not start with '.'`);
  }
}

function concatChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0];
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function ancestorDirs(relPath: string): string[] {
  const parts = relPath.split("/");
  const result: string[] = [];
  for (let i = 1; i < parts.length; i += 1) {
    result.push(parts.slice(0, i).join("/"));
  }
  return result;
}

export function parseSingleRootZip(
  zipBytes: Uint8Array,
  limits: ZipExtractLimits,
  options: ParseSingleRootZipOptions,
): SafeZipArchive {
  const { label, skipEntry } = options;
  if (zipBytes.byteLength === 0) {
    throw new ValidationError(`${label} package is empty`);
  }
  if (zipBytes.byteLength > limits.maxZipBytes) {
    throw new ValidationError(`${label} package exceeds size limit (${zipBytes.byteLength} bytes)`);
  }
  const expectedEntries = readEocdEntryCount(zipBytes, limits, label);
  if (expectedEntries === 0) {
    throw new ValidationError(`${label} package is empty`);
  }

  let abortError: Error | null = null;
  let entryCount = 0;
  let declaredTotal = 0;
  let totalDecompressed = 0;
  let pendingEntries = 0;
  const topLevelNames = new Set<string>();
  const filePaths = new Set<string>();
  const dirPaths = new Set<string>();
  const explicitDirs = new Set<string>();
  const files: SafeZipFileEntry[] = [];

  const fail = (err: Error): void => {
    if (!abortError) abortError = err;
  };

  const handleFile = (file: UnzipFile): void => {
    if (abortError) return;
    entryCount += 1;
    if (entryCount > limits.maxEntries) {
      fail(new ValidationError(`${label} package exceeds entry limit (${limits.maxEntries})`));
      return;
    }

    const rawName = file.name;
    if (
      rawName.length === 0 ||
      rawName.includes("\0") ||
      rawName.startsWith("/") ||
      rawName.startsWith("\\") ||
      DRIVE_PREFIX_RE.test(rawName)
    ) {
      fail(new ValidationError(`zip entry escapes extraction directory: ${rawName}`));
      return;
    }

    for (const seg of rawName.split(/[/\\]/)) {
      if (seg === "..") {
        fail(new ValidationError(`zip entry escapes extraction directory: ${rawName}`));
        return;
      }
    }

    const isDir = rawName.endsWith("/");
    const trimmedPath = isDir ? rawName.slice(0, -1) : rawName;
    if (trimmedPath.length === 0) {
      fail(new ValidationError(`zip entry escapes extraction directory: ${rawName}`));
      return;
    }

    const parts = trimmedPath.split("/");
    const top = parts[0];
    if (!isDir && parts.length === 1) {
      fail(new ValidationError(`${label} package must contain a single top-level directory`));
      return;
    }

    try {
      assertValidArchiveFolderName(top, label);
    } catch (err) {
      fail(err instanceof Error ? err : new ValidationError(String(err)));
      return;
    }

    topLevelNames.add(top);
    if (topLevelNames.size > 1) {
      fail(new ValidationError(`${label} package must contain a single top-level directory`));
      return;
    }

    const subParts = parts.slice(1);
    for (const seg of subParts) {
      if (seg === "" || seg === "." || seg.includes("\\")) {
        fail(new ValidationError(`zip entry has invalid path: ${rawName}`));
        return;
      }
    }

    const relInside = subParts.join("/");
    if (relInside !== "" && skipEntry?.(relInside)) {
      return;
    }

    if (isDir) {
      if (relInside !== "") {
        if (filePaths.has(relInside)) {
          fail(new ValidationError(`zip entry path conflict: ${rawName}`));
          return;
        }
        for (const ancestor of ancestorDirs(relInside)) {
          if (filePaths.has(ancestor)) {
            fail(new ValidationError(`zip entry path conflict: ${rawName}`));
            return;
          }
          dirPaths.add(ancestor);
        }
        dirPaths.add(relInside);
        explicitDirs.add(relInside);
      }
      return;
    }

    if (filePaths.has(relInside) || dirPaths.has(relInside)) {
      fail(new ValidationError(`zip entry path conflict: ${rawName}`));
      return;
    }
    for (const ancestor of ancestorDirs(relInside)) {
      if (filePaths.has(ancestor)) {
        fail(new ValidationError(`zip entry path conflict: ${rawName}`));
        return;
      }
      dirPaths.add(ancestor);
    }
    filePaths.add(relInside);

    if (file.compression !== 0 && file.compression !== 8) {
      fail(new ValidationError(`unsupported zip compression method (${file.compression}): ${rawName}`));
      return;
    }

    if (typeof file.originalSize === "number") {
      if (file.originalSize > limits.maxEntryBytes) {
        fail(new ValidationError(`zip entry exceeds size limit: ${rawName}`));
        return;
      }
      declaredTotal += file.originalSize;
      if (declaredTotal > limits.maxTotalBytes) {
        fail(new ValidationError(`${label} package exceeds uncompressed size limit`));
        return;
      }
    }

    pendingEntries += 1;
    const chunks: Uint8Array[] = [];
    let entryBytes = 0;

    file.ondata = (err, chunk, final) => {
      if (abortError) {
        chunks.length = 0;
        file.ondata = NOOP;
        return;
      }
      if (err) {
        chunks.length = 0;
        fail(new ValidationError(`invalid zip entry "${rawName}": ${err.message}`));
        file.ondata = NOOP;
        return;
      }
      if (chunk && chunk.byteLength > 0) {
        entryBytes += chunk.byteLength;
        totalDecompressed += chunk.byteLength;
        if (entryBytes > limits.maxEntryBytes) {
          chunks.length = 0;
          fail(new ValidationError(`zip entry exceeds size limit: ${rawName}`));
          file.ondata = NOOP;
          return;
        }
        if (totalDecompressed > limits.maxTotalBytes) {
          chunks.length = 0;
          fail(new ValidationError(`${label} package exceeds uncompressed size limit`));
          file.ondata = NOOP;
          return;
        }
        chunks.push(chunk);
      }
      if (final) {
        pendingEntries -= 1;
        files.push({ relPath: relInside, data: concatChunks(chunks, entryBytes) });
      }
    };

    try {
      file.start();
    } catch (err) {
      chunks.length = 0;
      file.ondata = NOOP;
      fail(new ValidationError(`invalid zip entry "${rawName}": ${err instanceof Error ? err.message : String(err)}`));
    }
  };

  const unzipper = new Unzip(handleFile);
  unzipper.register(UnzipInflate);

  for (let offset = 0; offset < zipBytes.byteLength; offset += PUSH_CHUNK_BYTES) {
    const end = Math.min(offset + PUSH_CHUNK_BYTES, zipBytes.byteLength);
    const isLast = end >= zipBytes.byteLength;
    try {
      unzipper.push(zipBytes.subarray(offset, end), isLast);
    } catch (err) {
      if (abortError) throw abortError;
      throw new ValidationError(`invalid zip archive: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (abortError) throw abortError;
  }

  if (abortError) throw abortError;
  if (pendingEntries !== 0 || entryCount !== expectedEntries) {
    throw new ValidationError(`${label} package is truncated or corrupted`);
  }
  if (entryCount === 0 || topLevelNames.size !== 1) {
    throw new ValidationError(`${label} package is empty`);
  }

  return {
    folderName: [...topLevelNames][0],
    dirs: [...explicitDirs].sort(),
    files,
  };
}

export async function extractArchiveToFsPort(
  archive: SafeZipArchive,
  fsPort: FsPort,
  targetPrefix = "",
): Promise<void> {
  const createdDirs = new Set<string>();
  const ensureDir = async (relDir: string): Promise<void> => {
    if (!relDir || relDir === "." || createdDirs.has(relDir)) return;
    await fsPort.mkdirp(relDir);
    createdDirs.add(relDir);
  };

  if (targetPrefix) {
    await ensureDir(targetPrefix);
  }

  for (const dir of archive.dirs) {
    const destDir = targetPrefix ? join(targetPrefix, dir) : dir;
    await ensureDir(destDir);
  }

  for (const file of archive.files) {
    const destPath = targetPrefix ? join(targetPrefix, file.relPath) : file.relPath;
    await ensureDir(dirname(destPath));
    await fsPort.writeBinaryFile(destPath, file.data);
  }
}
