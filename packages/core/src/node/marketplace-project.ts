import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { nanoid } from "nanoid";
import { moveDirAtomic } from "./fs-move.js";
import { NodeFsPort } from "@spherse/storage/node";
import { extractMarketplaceProjectArchive, parseMarketplaceProjectZip } from "../store/project-zip.js";
import { PROJECT_ZIP_LIMITS } from "../utils/zip.js";
import { ConflictError, ValidationError } from "../errors.js";

const MAX_TARGET_ATTEMPTS = 100;

export interface MarketplaceProjectInstallResult {
  projectRoot: string;
  folderName: string;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.stat(target);
    return true;
  } catch {
    return false;
  }
}

async function resolveTargetDir(destDir: string, folderName: string): Promise<string> {
  for (let i = 1; i <= MAX_TARGET_ATTEMPTS; i += 1) {
    const candidate = path.join(destDir, i === 1 ? folderName : `${folderName}-${i}`);
    if (!(await pathExists(candidate))) return candidate;
  }
  throw new ConflictError(
    `unable to find a free target name for "${folderName}" under ${destDir}`,
  );
}

function isTargetOccupiedError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOTEMPTY" || code === "EEXIST" || code === "EPERM";
}

export async function installMarketplaceProjectZipBytes(
  zipBytes: Uint8Array,
  destDir: string,
): Promise<MarketplaceProjectInstallResult> {
  const archive = parseMarketplaceProjectZip(zipBytes);
  const folderName = archive.folderName;

  const destStat = await fs.stat(destDir).catch(() => null);
  if (!destStat?.isDirectory()) {
    throw new ValidationError(`destination is not a directory: ${destDir}`);
  }

  const extractRoot = path.join(os.tmpdir(), `marketplace-project-${nanoid()}`);
  const extractedDir = path.join(extractRoot, folderName);
  await fs.mkdir(extractedDir, { recursive: true });
  try {
    await extractMarketplaceProjectArchive(archive, new NodeFsPort(extractedDir));

    const targetDir = await resolveTargetDir(destDir, folderName);
    try {
      await moveDirAtomic(extractedDir, targetDir);
    } catch (err) {
      if (isTargetOccupiedError(err)) {
        throw new ConflictError(`destination already exists: ${targetDir}`);
      }
      throw err;
    }
    return { projectRoot: targetDir, folderName };
  } finally {
    await fs.rm(extractRoot, { recursive: true, force: true });
  }
}

export async function installMarketplaceProjectZip(
  zipPath: string,
  destDir: string,
): Promise<MarketplaceProjectInstallResult> {
  const stat = await fs.stat(zipPath);
  if (stat.size > PROJECT_ZIP_LIMITS.maxZipBytes) {
    throw new ValidationError(`marketplace project package exceeds size limit (${stat.size} bytes)`);
  }
  const buffer = await fs.readFile(zipPath);
  const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  return installMarketplaceProjectZipBytes(bytes, destDir);
}
