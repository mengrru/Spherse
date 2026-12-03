import path from "node:path";
import { CORE_FILE, MEMORY_DIR } from "../store/memory-port.js";
import type { ProjectStorageOptions } from "../store/storage-port.js";
import { NodeFsPort } from "./node-fs-port.js";
import { installSkillZip } from "./node-skill-install.js";
import { SqliteMemoryStore } from "./sqlite-memory-store.js";
import { SqliteSessionStore } from "./sqlite-session-store.js";

export function createNodeStorage(projectRoot: string): ProjectStorageOptions {
  const fsPort = new NodeFsPort(projectRoot);
  const absolute = (relPath: string): string => path.join(projectRoot, relPath);
  return {
    fsPort,
    sessionStoreFactory: (ctx) =>
      new SqliteSessionStore(
        absolute(path.posix.join(ctx.relAgentDir, "sessions.db")),
        ctx.agentId,
        ctx.logger,
        ctx.onSessionChange,
      ),
    memoryStoreFactory: (ctx) =>
      new SqliteMemoryStore(
        absolute(ctx.relAgentDir),
        fsPort,
        path.posix.join(ctx.relAgentDir, MEMORY_DIR, CORE_FILE),
        ctx.logger,
      ),
    installSkillZip: (zipPath, relSkillDir, fileWriteMutex, options) =>
      installSkillZip(zipPath, projectRoot, relSkillDir, fileWriteMutex, options),
  };
}
