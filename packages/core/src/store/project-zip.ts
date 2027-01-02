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

const TEMP_FILE_SUFFIXES = [".spdata.tmp", ".spmeta.tmp", ".sptrim.tmp", ".spmem.tmp", ".spsync.tmp"] as const;
const CORRUPT_BACKUP_RE = /^\.spherse\/agents\/[^/]+\/(?:sessions|memory)\/.*\.corrupt-[^/]+$/i;
const TEMP_SKILL_DIR_RE = /^\.spherse\/\.tmp-skill-(?:install|backup)-[^/]*(?:\/|$)/i;
const TEMP_DIR_RE = /^\.spherse\/tmp(?:\/|$)/i;
const TEMPLATE_EXCLUDED_PATTERNS: readonly RegExp[] = [
  /^\.spherse\/agents\/[^/]+\/sessions(?:\.migrating)?(?:\/|$)/i,
  /^\.spherse\/agents\/[^/]+\/sessions\.db/i,
  /^\.spherse\/agents\/[^/]+\/memory(?:\/|$)/i,
  /^\.spherse\/agents\/[^/]+\/mcp\.json$/i,
  /^\.spherse\/agents\/[^/]+\/triggers\/logs\.jsonl$/i,
  /^\.spherse\/attachments(?:\/|$)/i,
  /^\.spherse\/generated-images(?:\/|$)/i,
  /^\.spherse\/data(?:\/|$)/i,
];
const textDecoder = new TextDecoder("utf-8");

export type ProjectExportMode = "full" | "template";

export interface LocalProjectArchive extends SafeZipArchive {
  readonly projectName?: string;
}

export function isProjectExportSkippedEntry(
  relPath: string,
  isDirectory: boolean,
  mode: ProjectExportMode = "full",
): boolean {
  const normalized = relPath
    .replace(/\\/g, "/")
    .replace(/^(\.\/)+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
  if (TEMP_SKILL_DIR_RE.test(normalized) || TEMP_DIR_RE.test(normalized)) {
    return true;
  }
  if (!isDirectory) {
    const lower = normalized.toLowerCase();
    if (TEMP_FILE_SUFFIXES.some((suffix) => lower.endsWith(suffix)) || CORRUPT_BACKUP_RE.test(normalized)) {
      return true;
    }
  }
  if (mode === "template") {
    return TEMPLATE_EXCLUDED_PATTERNS.some((pattern) => pattern.test(normalized));
  }
  return false;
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
  options: { readonly rootFolderName: string; readonly mode?: ProjectExportMode },
): Promise<Uint8Array> {
  const mode = options.mode ?? "full";
  return packFsPortToZip(fsPort, {
    rootFolderName: options.rootFolderName,
    skipEntry: (relPath, isDirectory) => isProjectExportSkippedEntry(relPath, isDirectory, mode),
  });
}
