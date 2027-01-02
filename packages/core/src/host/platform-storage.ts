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

const STORAGE_PLUGIN_BRAND: unique symbol = Symbol("spherse.storagePlugin");

export interface StoragePlugin {
  readonly [STORAGE_PLUGIN_BRAND]: true;
  readonly name: string;
  readonly storage: ResolvedProjectStorageOptions;
  apply(ctx: Context): void;
}

export function isStoragePlugin(value: ProjectStorageOptions | StoragePlugin): value is StoragePlugin {
  return typeof value === "object" && value !== null && STORAGE_PLUGIN_BRAND in value;
}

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
        fileWriteMutex: ctx.fileWriteMutex,
      }));
  return {
    ...storage,
    sessionStoreFactory,
    memoryStoreFactory,
  };
}

function provideProjectStorage(ctx: Context, resolved: ResolvedProjectStorageOptions): void {
  ctx.provide("fs", resolved.fsPort);
  ctx.provide("sessionStore", resolved.sessionStoreFactory);
  ctx.provide("memoryStore", resolved.memoryStoreFactory);
}

export function createStoragePlugin(storage: ProjectStorageOptions): StoragePlugin {
  const resolved = resolveProjectStorage(storage);
  return {
    [STORAGE_PLUGIN_BRAND]: true,
    name: "platform-storage",
    storage: resolved,
    apply(ctx: Context) {
      provideProjectStorage(ctx, resolved);
    },
  };
}

export const PlatformStorageComponent = {
  name: "platform-storage",
  apply(ctx: Context, storage: ProjectStorageOptions) {
    provideProjectStorage(ctx, resolveProjectStorage(storage));
  },
} satisfies Component;

declare module "cordis" {
  interface Context {
    fs: FsPort;
    sessionStore: SessionStoreFactory;
    memoryStore: MemoryStoreFactory;
  }
}
