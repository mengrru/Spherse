import YAML from "yaml";
import { ProjectConfigNotFoundError, ValidationError } from "../errors.js";
import type { FsPort } from "./fs-port.js";
import {
  extractArchiveToFsPort,
  packFsPortToZip,
  parseProjectZipArchive,
  parseSingleRootZip,
  PROJECT_ZIP_LIMITS,
  type SafeZipArchive,
} from "../utils/zip.js";

const TEMP_FILE_SUFFIXES = [".spdata.tmp", ".spmeta.tmp", ".sptrim.tmp", ".spmem.tmp"] as const;
const TEMP_SKILL_DIR_RE = /^\.spherse\/\.tmp-skill-(?:install|backup)-/;
const textDecoder = new TextDecoder("utf-8");

export interface LocalProjectArchive extends SafeZipArchive {
  readonly projectName?: string;
}

export function isProjectExportSkippedEntry(relPath: string, isDirectory: boolean): boolean {
  if (isDirectory) {
    return TEMP_SKILL_DIR_RE.test(relPath);
  }
  return TEMP_FILE_SUFFIXES.some((suffix) => relPath.endsWith(suffix));
}

export function parseMarketplaceProjectZip(
  zipBytes: Uint8Array,
  options?: { skipEntry?: (relPath: string) => boolean },
): SafeZipArchive {
  return parseSingleRootZip(zipBytes, PROJECT_ZIP_LIMITS, {
    label: "marketplace project",
    skipEntry: options?.skipEntry,
  });
}

export function parseLocalProjectZip(
  zipBytes: Uint8Array,
  options?: { skipEntry?: (relPath: string) => boolean },
): LocalProjectArchive {
  const archive = parseProjectZipArchive(zipBytes, PROJECT_ZIP_LIMITS, {
    label: "project",
    skipEntry: options?.skipEntry,
  });
  const configFile = archive.files.find((entry) => entry.relPath === ".spherse/project.yaml");
  if (!configFile) {
    throw new ProjectConfigNotFoundError("project package is missing .spherse/project.yaml");
  }
  let parsed: unknown;
  try {
    parsed = YAML.parse(textDecoder.decode(configFile.data));
  } catch (err) {
    throw new ValidationError(
      `project.yaml is not valid YAML: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ValidationError("project.yaml is empty or invalid");
  }
  const rawName = (parsed as { name?: unknown }).name;
  const projectName = typeof rawName === "string" && rawName.trim().length > 0 ? rawName.trim() : undefined;
  return {
    ...archive,
    ...(projectName !== undefined ? { projectName } : {}),
  };
}

export async function extractMarketplaceProjectArchive(
  archive: SafeZipArchive,
  targetFsPort: FsPort,
): Promise<void> {
  await extractArchiveToFsPort(archive, targetFsPort);
}

export async function exportProjectZip(
  fsPort: FsPort,
  options: { readonly rootFolderName: string },
): Promise<Uint8Array> {
  return packFsPortToZip(fsPort, {
    rootFolderName: options.rootFolderName,
    skipEntry: isProjectExportSkippedEntry,
  });
}
