import { parseFrontmatter, type FrontmatterResult } from "../utils/frontmatter.js";
import { nanoid } from "nanoid";
import type { FsPort } from "./fs-port.js";
import type { FileWriteMutex } from "../utils/file-write-mutex.js";
import { dirname, join } from "../utils/paths.js";
import { extractArchiveToFsPort, parseSingleRootZip, SKILL_ZIP_LIMITS } from "../utils/zip.js";
import { ConflictError, ValidationError } from "../errors.js";

function tempSiblingDir(relSkillDir: string, prefix: string): string {
  const parent = dirname(relSkillDir);
  const name = `${prefix}-${nanoid()}`;
  return parent === "." ? name : join(parent, name);
}

export async function installSkillZipBytes(
  zipBytes: Uint8Array,
  fsPort: FsPort,
  relSkillDir: string,
  fileWriteMutex: FileWriteMutex,
  options?: { overwrite?: boolean },
): Promise<string> {
  const archive = parseSingleRootZip(zipBytes, SKILL_ZIP_LIMITS, { label: "skill" });
  const skillFolder = archive.folderName;

  const skillMdEntry = archive.files.find((entry) => entry.relPath === "SKILL.md");
  if (!skillMdEntry) {
    throw new ValidationError(`skill package is missing ${skillFolder}/SKILL.md`);
  }

  let parsed: FrontmatterResult;
  try {
    parsed = parseFrontmatter(new TextDecoder("utf-8").decode(skillMdEntry.data));
  } catch (err) {
    throw new ValidationError(
      `skill SKILL.md has invalid frontmatter: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const fmName = parsed.data.name;
  const fmDescription = parsed.data.description;
  if (typeof fmName !== "string" || !fmName.trim() || typeof fmDescription !== "string" || !fmDescription.trim()) {
    throw new ValidationError("skill SKILL.md must have valid name and description frontmatter");
  }
  if (fmName !== skillFolder) {
    throw new ValidationError(
      `skill frontmatter name "${fmName}" does not match folder name "${skillFolder}"`,
    );
  }

  const relTargetDir = join(relSkillDir, skillFolder);
  await fileWriteMutex.run(relTargetDir, async () => {
    const exists = (await fsPort.stat(relTargetDir)) !== null;
    if (exists && !options?.overwrite) {
      throw new ConflictError(`Skill "${skillFolder}" already exists`);
    }

    const stagingDir = tempSiblingDir(relSkillDir, ".tmp-skill-install");
    try {
      await extractArchiveToFsPort(archive, fsPort, stagingDir);
      await fsPort.mkdirp(relSkillDir);

      if (exists) {
        const backupDir = tempSiblingDir(relSkillDir, ".tmp-skill-backup");
        try {
          await fsPort.rename(relTargetDir, backupDir);
        } catch (err) {
          await fsPort.rm(backupDir, { recursive: true }).catch(() => {});
          throw err;
        }
        try {
          await fsPort.rename(stagingDir, relTargetDir);
        } catch (err) {
          const originalError =
            err instanceof Error ? err : new Error(`skill install failed: ${String(err)}`);
          await fsPort.rm(relTargetDir, { recursive: true }).catch(() => {});
          try {
            await fsPort.rename(backupDir, relTargetDir);
          } catch (rollbackErr: unknown) {
            throw new Error(
              `skill "${skillFolder}" install failed and rollback also failed; the previous version is preserved at ${backupDir} (${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)})`,
              { cause: originalError },
            );
          }
          throw originalError;
        }
        await fsPort.rm(backupDir, { recursive: true }).catch(() => {});
      } else {
        try {
          await fsPort.rename(stagingDir, relTargetDir);
        } catch (err) {
          await fsPort.rm(relTargetDir, { recursive: true }).catch(() => {});
          throw err;
        }
      }
    } finally {
      await fsPort.rm(stagingDir, { recursive: true }).catch(() => {});
    }
  });

  return skillFolder;
}
