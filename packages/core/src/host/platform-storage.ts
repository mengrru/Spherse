import type { Component, Context } from "../cordis.js";
import type { FsPort } from "../store/fs-port.js";
import type { MemoryStoreFactory, ProjectStorageOptions, SessionStoreFactory } from "../store/storage-port.js";

export const PLATFORM_SERVICES = ["fs", "sessionStore", "memoryStore"] as const;

export const PlatformStorageComponent = {
  name: "platform-storage",
  apply(ctx: Context, storage: ProjectStorageOptions) {
    ctx.provide("fs", storage.fsPort);
    ctx.provide("sessionStore", storage.sessionStoreFactory);
    ctx.provide("memoryStore", storage.memoryStoreFactory);
  },
} satisfies Component;

declare module "cordis" {
  interface Context {
    fs: FsPort;
    sessionStore: SessionStoreFactory;
    memoryStore: MemoryStoreFactory;
  }
}
