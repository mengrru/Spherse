import fs from "node:fs/promises";
import { NodeFsPort } from "@spherse/storage/node";
import { installSkillZipBytes } from "../store/skill-zip.js";
import { SKILL_ZIP_LIMITS } from "../utils/zip.js";
import type { FileWriteMutex } from "../utils/file-write-mutex.js";
import { ValidationError } from "../errors.js";

export async function installSkillZip(
  zipPath: string,
  projectRoot: string,
  relSkillDir: string,
  fileWriteMutex: FileWriteMutex,
  options?: { overwrite?: boolean },
): Promise<string> {
  const stat = await fs.stat(zipPath);
  if (stat.size > SKILL_ZIP_LIMITS.maxZipBytes) {
    throw new ValidationError(`skill package exceeds size limit (${stat.size} bytes)`);
  }
  const buffer = await fs.readFile(zipPath);
  const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  return installSkillZipBytes(bytes, new NodeFsPort(projectRoot), relSkillDir, fileWriteMutex, options);
}
