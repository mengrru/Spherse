import type { Component, Context } from "../cordis.js";
import type { FsPort } from "../store/fs-port.js";
import { JsonlMemoryStore } from "../store/jsonl-memory-store.js";
import { JsonlSessionStore } from "../store/jsonl-session-store.js";
import type {
  MemoryStoreFactory,
  ProjectStorageOptions,
  ResolvedProjectStorageOptions,
  SessionStoreFactory,
} from "../store/storage-port.js";

export const PLATFORM_SERVICES = ["fs", "sessionStore", "memoryStore"] as const;

export function resolveProjectStorage(storage: ProjectStorageOptions): ResolvedProjectStorageOptions {
  const sessionStoreFactory: SessionStoreFactory =
    storage.sessionStoreFactory ??
    ((ctx) =>
      new JsonlSessionStore(storage.fsPort, ctx.relAgentDir, ctx.agentId, {
        logger: ctx.logger,
        onSessionChange: ctx.onSessionChange,
      }));
  const memoryStoreFactory: MemoryStoreFactory =
    storage.memoryStoreFactory ??
    ((ctx) =>
      new JsonlMemoryStore(ctx.fsPort, ctx.relAgentDir, {
        logger: ctx.logger,
      }));
  return {
    ...storage,
    sessionStoreFactory,
    memoryStoreFactory,
  };
}

export const PlatformStorageComponent = {
  name: "platform-storage",
  apply(ctx: Context, storage: ProjectStorageOptions) {
    const resolved = resolveProjectStorage(storage);
    ctx.provide("fs", resolved.fsPort);
    ctx.provide("sessionStore", resolved.sessionStoreFactory);
    ctx.provide("memoryStore", resolved.memoryStoreFactory);
  },
} satisfies Component;

declare module "cordis" {
  interface Context {
    fs: FsPort;
    sessionStore: SessionStoreFactory;
    memoryStore: MemoryStoreFactory;
  }
}
