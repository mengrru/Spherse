import { IdbMemoryStore } from "../../store/idb-memory-store.js";
import { IdbSessionStore } from "../../store/idb-session-store.js";
import { deleteDatabase } from "../../store/idb-util.js";
import { OpfsFsPort } from "../../store/opfs-fs-port.js";
import type { ProjectStorageOptions } from "../../store/storage-port.js";

export interface BrowserStorage {
  readonly storage: ProjectStorageOptions;
  ready(): Promise<void>;
  destroy(): Promise<void>;
}

function lazy<T extends object>(open: () => Promise<T>, opened: Promise<void>[]): T {
  let inner: T | null = null;
  const ready = open().then((store) => {
    inner = store;
  });
  opened.push(ready);
  return new Proxy(Object.create(null) as T, {
    get(_target, prop) {
      if (prop === "then") return undefined;
      if (prop === "ready") return ready;
      return (...args: unknown[]) => {
        if (!inner) throw new Error(`browser store is not ready yet: ${String(prop)}`);
        const member = Reflect.get(inner, prop, inner) as (...values: unknown[]) => unknown;
        return Reflect.apply(member, inner, args);
      };
    },
  });
}

export async function createBrowserStorage(rootName: string): Promise<BrowserStorage> {
  const fsPort = await OpfsFsPort.open(rootName);
  const opened: Promise<void>[] = [];
  const databases: string[] = [];
  const storage: ProjectStorageOptions = {
    fsPort,
    sessionStoreFactory: (ctx) => {
      const key = `${rootName}/${ctx.relAgentDir}`;
      databases.push(`spherse-sessions:${key}`);
      return lazy(() => IdbSessionStore.open(key, ctx.agentId, ctx.logger, ctx.onSessionChange), opened);
    },
    memoryStoreFactory: (ctx) => {
      const key = `${rootName}/${ctx.relAgentDir}`;
      databases.push(`spherse-memory:${key}`);
      return lazy(() => IdbMemoryStore.open(key, ctx.fsPort, undefined, ctx.logger), opened);
    },
  };
  return {
    storage,
    ready: async () => {
      await Promise.all(opened);
    },
    async destroy() {
      try {
        for (const name of databases) await deleteDatabase(name);
      } finally {
        await fsPort.destroy();
      }
    },
  };
}
