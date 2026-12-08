import { strFromU8, Unzip, UnzipInflate, Zip, ZipDeflate, ZipPassThrough, type UnzipFile } from "fflate";
import { dirname, join } from "./paths.js";
import { toProjectRelativePath } from "./path-safety.js";
import { ProjectConfigNotFoundError, ValidationError } from "../errors.js";
import { isMissingFileError, type FsPort } from "../store/fs-port.js";

const PUSH_CHUNK_BYTES = 16 * 1024;
const LFH_SIGNATURE = 0x04034b50;
const CDH_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;
const LFH_FIXED_BYTES = 30;
const CDH_FIXED_BYTES = 46;
const EOCD_MIN_BYTES = 22;
const EOCD_MAX_COMMENT = 65_535;
const GPB_UTF8_FLAG = 0x0800;
const INFOZIP_UNICODE_PATH_EXTRA_ID = 0x7075;
const ZIP_VIRTUAL_ROOT = "/__zip_root__";
const INVALID_FOLDER_NAME_RE = /[/\\:]/;
const DRIVE_PREFIX_RE = /^[a-zA-Z]:/;
const SANITIZE_ZIP_NAME_RE = /[/\\:*?"<>|]+/g;
const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const PROJECT_CONFIG_REL_PATH = ".spherse/project.yaml";
const PRECOMPRESSED_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "mp4",
  "m4v",
  "webm",
  "mov",
  "mp3",
  "aac",
  "m4a",
  "ogg",
  "opus",
  "woff2",
  "zip",
  "gz",
  "br",
  "7z",
  "pdf",
]);
const NOOP = () => {};

function createDecoder(encoding: string, options?: TextDecoderOptions): TextDecoder | null {
  try {
    return new TextDecoder(encoding, options);
  } catch {
    return null;
  }
}

const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const gb18030FatalDecoder = createDecoder("gb18030", { fatal: true });
const windows1252Decoder = createDecoder("windows-1252");
const MACOSX_PREFIX_BYTES = [0x5f, 0x5f, 0x4d, 0x41, 0x43, 0x4f, 0x53, 0x58];

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let crc = i;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    table[i] = crc >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function tryDecode(decoder: TextDecoder | null, bytes: Uint8Array): string | null {
  if (!decoder) return null;
  try {
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}

function isAsciiBytes(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.byteLength; i += 1) {
    if (bytes[i] >= 0x80) return false;
  }
  return true;
}

function isMacOsJunkRawName(bytes: Uint8Array): boolean {
  if (bytes.byteLength <= MACOSX_PREFIX_BYTES.length) return false;
  for (let i = 0; i < MACOSX_PREFIX_BYTES.length; i += 1) {
    if (bytes[i] !== MACOSX_PREFIX_BYTES[i]) return false;
  }
  const sep = bytes[MACOSX_PREFIX_BYTES.length];
  return sep === 0x2f || sep === 0x5c;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function parseUnicodePathExtraField(extraBytes: Uint8Array, rawNameBytes: Uint8Array): string | null {
  const view = new DataView(extraBytes.buffer, extraBytes.byteOffset, extraBytes.byteLength);
  let pos = 0;
  let expectedCrc: number | null = null;
  while (pos + 4 <= extraBytes.byteLength) {
    const headerId = view.getUint16(pos, true);
    const dataSize = view.getUint16(pos + 2, true);
    const dataStart = pos + 4;
    const dataEnd = dataStart + dataSize;
    if (dataEnd > extraBytes.byteLength) break;
    if (headerId === INFOZIP_UNICODE_PATH_EXTRA_ID && dataSize > 5) {
      if (extraBytes[dataStart] === 1) {
        const nameCrc32 = view.getUint32(dataStart + 1, true);
        if (expectedCrc === null) expectedCrc = crc32(rawNameBytes);
        if (nameCrc32 === expectedCrc) {
          const decoded = tryDecode(utf8FatalDecoder, extraBytes.subarray(dataStart + 5, dataEnd));
          if (decoded !== null) return decoded;
        }
      }
    }
    pos = dataEnd;
  }
  return null;
}

interface RawDirectoryEntry {
  readonly localHeaderOffset: number;
  readonly lfhHeaderEnd: number;
  readonly cdFlags: number;
  readonly lfhFlags: number;
  readonly rawNameBytes: Uint8Array;
  readonly cdExtraBytes: Uint8Array;
  readonly lfhExtraBytes: Uint8Array;
}

interface DecodedDirectoryEntry {
  readonly expectedFflateName: string;
  readonly decodedName: string;
}

function tryDecodeAll(decoder: TextDecoder | null, entries: readonly RawDirectoryEntry[]): string[] | null {
  if (!decoder) return null;
  const decodedList: string[] = [];
  for (const entry of entries) {
    const decoded = tryDecode(decoder, entry.rawNameBytes);
    if (decoded === null) return null;
    decodedList.push(decoded);
  }
  return decodedList;
}

function decodeLegacyEntryFallback(bytes: Uint8Array): string {
  const utf8 = tryDecode(utf8FatalDecoder, bytes);
  if (utf8 !== null) return utf8;
  const gb18030 = tryDecode(gb18030FatalDecoder, bytes);
  if (gb18030 !== null) return gb18030;
  if (windows1252Decoder) return windows1252Decoder.decode(bytes);
  return strFromU8(bytes, true);
}

function decodeDirectoryEntries(rawEntries: readonly RawDirectoryEntry[]): DecodedDirectoryEntry[] {
  const resolvedNames: Array<string | null> = new Array(rawEntries.length).fill(null);
  const legacyIndices: number[] = [];

  for (let i = 0; i < rawEntries.length; i += 1) {
    const entry = rawEntries[i];
    let resolved: string | null = null;
    if (((entry.cdFlags | entry.lfhFlags) & GPB_UTF8_FLAG) !== 0) {
      resolved = tryDecode(utf8FatalDecoder, entry.rawNameBytes);
    }
    if (resolved === null) {
      resolved =
        parseUnicodePathExtraField(entry.cdExtraBytes, entry.rawNameBytes) ??
        parseUnicodePathExtraField(entry.lfhExtraBytes, entry.rawNameBytes);
    }
    if (resolved === null && isAsciiBytes(entry.rawNameBytes)) {
      resolved = strFromU8(entry.rawNameBytes, true);
    }
    if (resolved !== null) {
      resolvedNames[i] = resolved;
    } else {
      legacyIndices.push(i);
    }
  }

  if (legacyIndices.length > 0) {
    const primaryLegacyIndices = legacyIndices.filter(
      (idx) => !isMacOsJunkRawName(rawEntries[idx].rawNameBytes),
    );
    const votingIndices = primaryLegacyIndices.length > 0 ? primaryLegacyIndices : legacyIndices;
    const votingEntries = votingIndices.map((idx) => rawEntries[idx]);
    const uniformDecoded =
      tryDecodeAll(utf8FatalDecoder, votingEntries) ??
      tryDecodeAll(gb18030FatalDecoder, votingEntries);
    if (uniformDecoded !== null) {
      for (let i = 0; i < votingIndices.length; i += 1) {
        resolvedNames[votingIndices[i]] = uniformDecoded[i];
      }
    }
    for (const idx of legacyIndices) {
      if (resolvedNames[idx] === null) {
        resolvedNames[idx] = decodeLegacyEntryFallback(rawEntries[idx].rawNameBytes);
      }
    }
  }

  return rawEntries.map((entry, idx) => ({
    expectedFflateName: strFromU8(entry.rawNameBytes, (entry.lfhFlags & GPB_UTF8_FLAG) === 0),
    decodedName: resolvedNames[idx]!.normalize("NFC"),
  }));
}

function readZipDirectoryEntries(
  zipBytes: Uint8Array,
  limits: ZipExtractLimits,
  label: string,
): DecodedDirectoryEntry[] {
  if (zipBytes.byteLength < EOCD_MIN_BYTES) {
    throw new ValidationError(`${label} package is truncated or corrupted`);
  }
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const minOffset = Math.max(0, zipBytes.byteLength - EOCD_MIN_BYTES - EOCD_MAX_COMMENT);
  let eocdOffset = -1;
  let totalEntries = 0;
  let cdSize = 0;
  let cdOffset = 0;
  for (let offset = zipBytes.byteLength - EOCD_MIN_BYTES; offset >= minOffset; offset -= 1) {
    if (view.getUint32(offset, true) !== EOCD_SIGNATURE) continue;
    const commentLen = view.getUint16(offset + 20, true);
    if (offset + EOCD_MIN_BYTES + commentLen !== zipBytes.byteLength) continue;
    totalEntries = view.getUint16(offset + 10, true);
    cdSize = view.getUint32(offset + 12, true);
    cdOffset = view.getUint32(offset + 16, true);
    eocdOffset = offset;
    break;
  }
  if (eocdOffset === -1) {
    throw new ValidationError(`${label} package is truncated or corrupted`);
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ValidationError(`${label} package exceeds entry limit (${limits.maxEntries})`);
  }
  const cdEnd = cdOffset + cdSize;
  if (cdEnd > eocdOffset) {
    throw new ValidationError(`${label} package is truncated or corrupted`);
  }
  if (totalEntries > limits.maxEntries) {
    throw new ValidationError(`${label} package exceeds entry limit (${limits.maxEntries})`);
  }
  if (totalEntries === 0) {
    return [];
  }

  const rawEntries: RawDirectoryEntry[] = [];
  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + CDH_FIXED_BYTES > cdEnd || view.getUint32(pos, true) !== CDH_SIGNATURE) {
      throw new ValidationError(`${label} package is truncated or corrupted`);
    }
    const cdFlags = view.getUint16(pos + 8, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);
    const entryEnd = pos + CDH_FIXED_BYTES + nameLen + extraLen + commentLen;
    if (entryEnd > cdEnd) {
      throw new ValidationError(`${label} package is truncated or corrupted`);
    }
    const cdNameBytes = zipBytes.subarray(pos + CDH_FIXED_BYTES, pos + CDH_FIXED_BYTES + nameLen);
    const cdExtraBytes = zipBytes.subarray(
      pos + CDH_FIXED_BYTES + nameLen,
      pos + CDH_FIXED_BYTES + nameLen + extraLen,
    );
    pos = entryEnd;

    if (
      localHeaderOffset + LFH_FIXED_BYTES > cdOffset ||
      view.getUint32(localHeaderOffset, true) !== LFH_SIGNATURE
    ) {
      throw new ValidationError(`${label} package is truncated or corrupted`);
    }
    const lfhFlags = view.getUint16(localHeaderOffset + 6, true);
    const lfhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lfhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const lfhHeaderEnd = localHeaderOffset + LFH_FIXED_BYTES + lfhNameLen + lfhExtraLen;
    if (lfhHeaderEnd > cdOffset) {
      throw new ValidationError(`${label} package is truncated or corrupted`);
    }
    const lfhNameBytes = zipBytes.subarray(
      localHeaderOffset + LFH_FIXED_BYTES,
      localHeaderOffset + LFH_FIXED_BYTES + lfhNameLen,
    );
    if (!bytesEqual(cdNameBytes, lfhNameBytes)) {
      throw new ValidationError(`${label} package is truncated or corrupted`);
    }
    const lfhExtraBytes = zipBytes.subarray(
      localHeaderOffset + LFH_FIXED_BYTES + lfhNameLen,
      lfhHeaderEnd,
    );
    rawEntries.push({
      localHeaderOffset,
      lfhHeaderEnd,
      cdFlags,
      lfhFlags,
      rawNameBytes: cdNameBytes,
      cdExtraBytes,
      lfhExtraBytes,
    });
  }
  if (pos !== cdEnd) {
    throw new ValidationError(`${label} package is truncated or corrupted`);
  }

  rawEntries.sort((a, b) => a.localHeaderOffset - b.localHeaderOffset);
  for (let i = 1; i < rawEntries.length; i += 1) {
    if (rawEntries[i].localHeaderOffset < rawEntries[i - 1].lfhHeaderEnd) {
      throw new ValidationError(`${label} package is truncated or corrupted`);
    }
  }

  return decodeDirectoryEntries(rawEntries);
}

function assertCanonicalZipPath(relPath: string, rawName: string): void {
  try {
    const canonical = toProjectRelativePath(ZIP_VIRTUAL_ROOT, relPath);
    if (canonical !== relPath) {
      throw new ValidationError(`zip entry escapes extraction directory: ${rawName}`);
    }
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    throw new ValidationError(`zip entry escapes extraction directory: ${rawName}`);
  }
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
  const directoryEntries = readZipDirectoryEntries(zipBytes, limits, label);
  const expectedEntries = directoryEntries.length;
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
    const entryMeta = directoryEntries[entryCount];
    entryCount += 1;
    if (entryCount > limits.maxEntries) {
      fail(new ValidationError(`${label} package exceeds entry limit (${limits.maxEntries})`));
      return;
    }
    if (!entryMeta || file.name !== entryMeta.expectedFflateName) {
      fail(new ValidationError(`${label} package is truncated or corrupted`));
      return;
    }

    const rawName = entryMeta.decodedName;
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
      if (DRIVE_PREFIX_RE.test(seg)) {
        fail(new ValidationError(`zip entry escapes extraction directory: ${rawName}`));
        return;
      }
      if (seg === "" || seg === "." || seg.includes("\\")) {
        fail(new ValidationError(`zip entry has invalid path: ${rawName}`));
        return;
      }
    }

    const relInside = subParts.join("/");
    if (relInside !== "") {
      try {
        assertCanonicalZipPath(relInside, rawName);
      } catch (err) {
        fail(err instanceof Error ? err : new ValidationError(String(err)));
        return;
      }
    }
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

function isValidArchiveFolderName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed || name !== trimmed) return false;
  if (INVALID_FOLDER_NAME_RE.test(name)) return false;
  if (name.startsWith(".")) return false;
  return true;
}

function isOsJunkZipPath(normalizedPath: string): boolean {
  if (normalizedPath === "__MACOSX" || normalizedPath.startsWith("__MACOSX/")) {
    return true;
  }
  const lastSlash = normalizedPath.lastIndexOf("/");
  const base = lastSlash === -1 ? normalizedPath : normalizedPath.slice(lastSlash + 1);
  return base === ".DS_Store" || base.toLowerCase() === "thumbs.db";
}

function shouldSkipProjectZipEntry(
  normalizedPath: string,
  parts: readonly string[],
  skipEntry?: (relPath: string) => boolean,
): boolean {
  if (!skipEntry) return false;
  if (skipEntry(normalizedPath)) return true;
  if (parts.length >= 2 && parts[0] !== ".spherse") {
    return skipEntry(parts.slice(1).join("/"));
  }
  return false;
}

export function parseProjectZipArchive(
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
  const directoryEntries = readZipDirectoryEntries(zipBytes, limits, label);
  const expectedEntries = directoryEntries.length;
  if (expectedEntries === 0) {
    throw new ValidationError(`${label} package is empty`);
  }

  let abortError: Error | null = null;
  let entryCount = 0;
  let declaredTotal = 0;
  let totalDecompressed = 0;
  let pendingEntries = 0;
  let hasRootFile = false;
  const topLevelNames = new Set<string>();
  const rawFilePaths = new Set<string>();
  const rawDirPaths = new Set<string>();
  const rawExplicitDirs = new Set<string>();
  const rawFiles: SafeZipFileEntry[] = [];

  const fail = (err: Error): void => {
    if (!abortError) abortError = err;
  };

  const handleFile = (file: UnzipFile): void => {
    if (abortError) return;
    const entryMeta = directoryEntries[entryCount];
    entryCount += 1;
    if (entryCount > limits.maxEntries) {
      fail(new ValidationError(`${label} package exceeds entry limit (${limits.maxEntries})`));
      return;
    }
    if (!entryMeta || file.name !== entryMeta.expectedFflateName) {
      fail(new ValidationError(`${label} package is truncated or corrupted`));
      return;
    }

    const rawName = entryMeta.decodedName;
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

    const normalizedRaw = rawName.replace(/\\/g, "/");
    const isDir = normalizedRaw.endsWith("/");
    const trimmedPath = isDir ? normalizedRaw.slice(0, -1) : normalizedRaw;
    if (trimmedPath.length === 0) {
      fail(new ValidationError(`zip entry escapes extraction directory: ${rawName}`));
      return;
    }

    const parts = trimmedPath.split("/");
    for (const seg of parts) {
      if (seg === ".." || DRIVE_PREFIX_RE.test(seg)) {
        fail(new ValidationError(`zip entry escapes extraction directory: ${rawName}`));
        return;
      }
      if (seg === "" || seg === ".") {
        fail(new ValidationError(`zip entry has invalid path: ${rawName}`));
        return;
      }
    }

    const normalizedPath = parts.join("/");
    try {
      assertCanonicalZipPath(normalizedPath, rawName);
    } catch (err) {
      fail(err instanceof Error ? err : new ValidationError(String(err)));
      return;
    }
    if (isOsJunkZipPath(normalizedPath)) {
      return;
    }

    if (shouldSkipProjectZipEntry(normalizedPath, parts, skipEntry)) {
      return;
    }

    topLevelNames.add(parts[0]);
    if (!isDir && parts.length === 1) {
      hasRootFile = true;
    }

    if (isDir) {
      if (rawFilePaths.has(normalizedPath)) {
        fail(new ValidationError(`zip entry path conflict: ${rawName}`));
        return;
      }
      for (const ancestor of ancestorDirs(normalizedPath)) {
        if (rawFilePaths.has(ancestor)) {
          fail(new ValidationError(`zip entry path conflict: ${rawName}`));
          return;
        }
        rawDirPaths.add(ancestor);
      }
      rawDirPaths.add(normalizedPath);
      rawExplicitDirs.add(normalizedPath);
      return;
    }

    if (rawFilePaths.has(normalizedPath) || rawDirPaths.has(normalizedPath)) {
      fail(new ValidationError(`zip entry path conflict: ${rawName}`));
      return;
    }
    for (const ancestor of ancestorDirs(normalizedPath)) {
      if (rawFilePaths.has(ancestor)) {
        fail(new ValidationError(`zip entry path conflict: ${rawName}`));
        return;
      }
      rawDirPaths.add(ancestor);
    }
    rawFilePaths.add(normalizedPath);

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
        rawFiles.push({ relPath: normalizedPath, data: concatChunks(chunks, entryBytes) });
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

  if (rawFilePaths.has(PROJECT_CONFIG_REL_PATH)) {
    return {
      folderName: "",
      dirs: [...rawExplicitDirs].sort(),
      files: rawFiles,
    };
  }

  if (!hasRootFile && topLevelNames.size === 1) {
    const top = [...topLevelNames][0];
    const prefix = `${top}/`;
    if (!rawFilePaths.has(`${prefix}${PROJECT_CONFIG_REL_PATH}`)) {
      throw new ProjectConfigNotFoundError(`${label} package is missing ${PROJECT_CONFIG_REL_PATH}`);
    }
    const strippedDirs: string[] = [];
    for (const dir of rawExplicitDirs) {
      if (dir.startsWith(prefix)) {
        const stripped = dir.slice(prefix.length);
        if (stripped.length > 0) strippedDirs.push(stripped);
      }
    }
    const strippedFiles: SafeZipFileEntry[] = [];
    for (const entry of rawFiles) {
      if (entry.relPath.startsWith(prefix)) {
        strippedFiles.push({ relPath: entry.relPath.slice(prefix.length), data: entry.data });
      }
    }
    const trimmedTop = top.trim();
    return {
      folderName: isValidArchiveFolderName(trimmedTop) ? trimmedTop : "",
      dirs: strippedDirs.sort(),
      files: strippedFiles,
    };
  }

  throw new ProjectConfigNotFoundError(`${label} package is missing ${PROJECT_CONFIG_REL_PATH}`);
}

function replaceControlChars(input: string, replacement: string): string {
  let out = "";
  let inRun = false;
  for (const ch of input) {
    const code = ch.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) {
      if (!inRun) {
        out += replacement;
        inRun = true;
      }
    } else {
      out += ch;
      inRun = false;
    }
  }
  return out;
}

export function sanitizeZipRootFolderName(name: string): string {
  const replaced = replaceControlChars(name.normalize("NFC"), "-")
    .replace(SANITIZE_ZIP_NAME_RE, "-")
    .replace(/\s+/g, " ");
  const truncated = Array.from(replaced).slice(0, 80).join("");
  const cleaned = truncated.replace(/^[\s.]+|[\s.]+$/g, "");
  if (cleaned.length === 0 || WINDOWS_RESERVED_NAME_RE.test(cleaned)) {
    return "project";
  }
  return cleaned;
}

function isPrecompressedPath(relPath: string): boolean {
  const lastDot = relPath.lastIndexOf(".");
  if (lastDot === -1) return false;
  const lastSlash = relPath.lastIndexOf("/");
  if (lastDot < lastSlash) return false;
  return PRECOMPRESSED_EXTENSIONS.has(relPath.slice(lastDot + 1).toLowerCase());
}

export interface PackFsPortToZipOptions {
  readonly rootFolderName: string;
  readonly skipEntry?: (relPath: string, isDirectory: boolean) => boolean;
}

export async function packFsPortToZip(
  fsPort: FsPort,
  options: PackFsPortToZipOptions,
): Promise<Uint8Array> {
  const root = options.rootFolderName;
  assertValidArchiveFolderName(root, "project export");

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let zipError: Error | null = null;

  const zipper = new Zip((err, chunk) => {
    if (err) {
      if (!zipError) zipError = err;
      return;
    }
    if (chunk && chunk.byteLength > 0) {
      chunks.push(chunk);
      totalBytes += chunk.byteLength;
    }
  });

  const addDirEntry = (zipPath: string): void => {
    const entry = new ZipPassThrough(zipPath);
    zipper.add(entry);
    entry.push(new Uint8Array(0), true);
  };

  addDirEntry(`${root}/`);

  type WalkStatus = "missing" | "empty" | "non-empty";

  const walk = async (relDir: string): Promise<WalkStatus> => {
    let entries;
    try {
      entries = await fsPort.readdir(relDir);
    } catch (err) {
      if (relDir !== "" && isMissingFileError(err)) return "missing";
      throw err;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    let keptAny = false;
    for (const entry of entries) {
      if (zipError) throw zipError;
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (options.skipEntry?.(relPath, entry.isDirectory)) {
        continue;
      }
      if (entry.isDirectory) {
        const status = await walk(relPath);
        if (status === "missing") {
          continue;
        }
        if (status === "empty") {
          addDirEntry(`${root}/${relPath}/`);
        }
        keptAny = true;
      } else {
        let bytes: Uint8Array;
        try {
          bytes = await fsPort.readBinaryFile(relPath);
        } catch (err) {
          if (isMissingFileError(err)) continue;
          throw err;
        }
        const zipPath = `${root}/${relPath}`;
        const stream = isPrecompressedPath(relPath)
          ? new ZipPassThrough(zipPath)
          : new ZipDeflate(zipPath, { level: 6 });
        zipper.add(stream);
        stream.push(bytes, true);
        keptAny = true;
      }
    }
    return keptAny ? "non-empty" : "empty";
  };

  await walk("");
  if (zipError) throw zipError;
  zipper.end();
  if (zipError) throw zipError;
  return concatChunks(chunks, totalBytes);
}
