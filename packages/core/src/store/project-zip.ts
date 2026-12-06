import type { FsPort } from "./fs-port.js";
import {
  extractArchiveToFsPort,
  parseSingleRootZip,
  PROJECT_ZIP_LIMITS,
  type SafeZipArchive,
} from "../utils/zip.js";

export function parseMarketplaceProjectZip(
  zipBytes: Uint8Array,
  options?: { skipEntry?: (relPath: string) => boolean },
): SafeZipArchive {
  return parseSingleRootZip(zipBytes, PROJECT_ZIP_LIMITS, {
    label: "marketplace project",
    skipEntry: options?.skipEntry,
  });
}

export async function extractMarketplaceProjectArchive(
  archive: SafeZipArchive,
  targetFsPort: FsPort,
): Promise<void> {
  await extractArchiveToFsPort(archive, targetFsPort);
}
