import type { Logger } from "../logger.js";
import type { SessionChangePayload, SessionStorePort } from "./session-port.js";
import type { MemoryStorePort } from "./memory-port.js";
import type { FsPort } from "./fs-port.js";

export interface SessionStoreFactoryContext {
  agentId: string;
  relAgentDir: string;
  logger: Logger;
  onSessionChange?: (payload: SessionChangePayload) => void;
}

export type SessionStoreFactory = (context: SessionStoreFactoryContext) => SessionStorePort;

export interface MemoryStoreFactoryContext {
  relAgentDir: string;
  logger: Logger;
  fsPort: FsPort;
  fileWriteMutex?: import("../utils/file-write-mutex.js").FileWriteMutex;
}

export type MemoryStoreFactory = (context: MemoryStoreFactoryContext) => MemoryStorePort;

export type SkillZipInstaller = (
  zipPath: string,
  relSkillDir: string,
  fileWriteMutex: import("../utils/file-write-mutex.js").FileWriteMutex,
  options?: { overwrite?: boolean },
) => Promise<string>;

export interface ProjectStorageOptions {
  fsPort: FsPort;
  sessionStoreFactory?: SessionStoreFactory;
  memoryStoreFactory?: MemoryStoreFactory;
  installSkillZip?: SkillZipInstaller;
}

export interface ResolvedProjectStorageOptions extends ProjectStorageOptions {
  sessionStoreFactory: SessionStoreFactory;
  memoryStoreFactory: MemoryStoreFactory;
}
