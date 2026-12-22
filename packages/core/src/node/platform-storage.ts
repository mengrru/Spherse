import type { ProjectStorageOptions } from "../store/storage-port.js";
import { NodeFsPort } from "@spherse/storage/node";
import { installSkillZip } from "./node-skill-install.js";

export function createNodeStorage(projectRoot: string): ProjectStorageOptions {
  const fsPort = new NodeFsPort(projectRoot);
  return {
    fsPort,
    installSkillZip: (zipPath, relSkillDir, fileWriteMutex, options) =>
      installSkillZip(zipPath, projectRoot, relSkillDir, fileWriteMutex, options),
  };
}
