import {
  OpfsFsPort,
  openProject,
  type AgentHost,
  type Logger,
  type OpenProjectHandle,
} from "@spherse/core";
import type { RpcLogger, RpcProjectInfo } from "@spherse/rpc/host";
import type { RunConfigFanout } from "@spherse/rpc/model-settings";
import {
  attachProjectRpc,
  closeProject,
  type AnyRpcChannel,
  type AnyRpcGroup,
  type ProjectChatHub,
  type RpcRegistry,
} from "@spherse/rpc/registry";
import { LazyMemoryStore, LazySessionStore } from "./lazy-stores.js";
import { readOpfsJson, storageScope, writeOpfsJson } from "./opfs-json.js";
import { StoreLoadTracker } from "./store-barrier.js";

const REGISTRY_FILE = `${storageScope()}spherse-registry.json`;
const STORE_LOAD_TIMEOUT_MS = 10_000;
const STORE_WARMUP_BUDGET_MS = 5_000;

export interface RegistryEntry {
  id: string;
  name: string;
  dirName: string;
  createdAt: number;
  lastOpened: string;
}

interface RegistryFile {
  projects: RegistryEntry[];
}

export interface ProjectRecord {
  projectId: string;
  entry: RegistryEntry;
  handle: OpenProjectHandle;
  rpc: RpcRegistry;
}

export interface BrowserProjectRegistryOptions {
  chatHub: ProjectChatHub;
  fanout: RunConfigFanout;
  groups: ReadonlyArray<AnyRpcGroup>;
  channels?: ReadonlyArray<AnyRpcChannel>;
  logger?: RpcLogger;
  storeLoadTimeoutMs?: number;
  warmupBudgetMs?: number;
}

function sanitizeName(name: string): string {
  const sanitized = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return sanitized.length > 0 ? sanitized : "project";
}

export class BrowserProjectRegistry {
  private entries: RegistryEntry[] = [];
  private readonly records = new Map<string, ProjectRecord>();
  private readonly pendingOpens = new Map<string, Promise<ProjectRecord>>();
  private readonly removing = new Map<string, Promise<void>>();
  private readonly storeLoads: StoreLoadTracker;
  private readonly warmupBudgetMs: number;
  private readonly host: AgentHost;
  private readonly logger: Logger;
  private readonly rpcLogger: RpcLogger | undefined;
  private readonly chatHub: ProjectChatHub;
  private readonly fanout: RunConfigFanout;
  private readonly groups: ReadonlyArray<AnyRpcGroup>;
  private readonly channels: ReadonlyArray<AnyRpcChannel>;

  constructor(logger: Logger, host: AgentHost, options: BrowserProjectRegistryOptions) {
    this.logger = logger;
    this.host = host;
    this.chatHub = options.chatHub;
    this.fanout = options.fanout;
    this.groups = options.groups;
    this.channels = options.channels ?? [];
    this.rpcLogger = options.logger;
    this.storeLoads = new StoreLoadTracker(options.storeLoadTimeoutMs ?? STORE_LOAD_TIMEOUT_MS);
    this.warmupBudgetMs = options.warmupBudgetMs ?? STORE_WARMUP_BUDGET_MS;
  }

  async load(): Promise<void> {
    const file = await readOpfsJson<RegistryFile>(REGISTRY_FILE, { projects: [] });
    this.entries = Array.isArray(file.projects) ? file.projects : [];
    await this.warmup();
  }

  private async warmup(): Promise<void> {
    const deadline = Date.now() + this.warmupBudgetMs;
    for (const entry of [...this.entries]) {
      try {
        await this.ensureOpen(entry, Math.max(0, deadline - Date.now()));
      } catch (err) {
        this.logger.warn({ err, dirName: entry.dirName }, "project warmup failed, skipping runtime");
      }
    }
  }

  private async persist(): Promise<void> {
    await writeOpfsJson(REGISTRY_FILE, { projects: this.entries });
  }

  async storesReady(projectId: string): Promise<void> {
    const dirName = this.records.get(projectId)?.entry.dirName;
    if (dirName === undefined) return;
    if ((await this.storeLoads.wait(dirName)) === "timeout") {
      throw new Error("project stores are still loading");
    }
  }

  private dirNameFor(name: string): string {
    const base = sanitizeName(name);
    const taken = new Set(this.entries.map((entry) => entry.dirName));
    if (!taken.has(base)) return base;
    for (let i = 2; ; i += 1) {
      const candidate = `${base}-${i}`;
      if (!taken.has(candidate)) return candidate;
    }
  }

  async create(name: string): Promise<string> {
    const trimmed = name.trim();
    if (trimmed.length === 0) throw new Error("project name is required");
    const existingByName = this.entries.find((entry) => entry.name === trimmed);
    if (existingByName) {
      const record = await this.ensureOpen(existingByName);
      return record.projectId;
    }
    const dirName = this.dirNameFor(trimmed);
    const entry: RegistryEntry = {
      id: "",
      name: trimmed,
      dirName,
      createdAt: Date.now(),
      lastOpened: new Date().toISOString(),
    };
    const record = await this.ensureOpen(entry);
    this.entries.push(record.entry);
    await this.persist();
    return record.projectId;
  }

  private ensureOpen(entry: RegistryEntry, waitBudgetMs?: number): Promise<ProjectRecord> {
    const existing = entry.id === "" ? undefined : this.records.get(entry.id);
    if (existing && existing.entry.dirName === entry.dirName) {
      existing.entry.lastOpened = new Date().toISOString();
      return Promise.resolve(existing);
    }
    const pending = this.pendingOpens.get(entry.dirName);
    if (pending) return pending;
    const removal = this.removing.get(entry.dirName);
    const open = (): Promise<ProjectRecord> => this.doOpen(entry, waitBudgetMs);
    const openPromise = removal ? removal.then(open) : open();
    const tracked = openPromise.then(
      (record) => {
        this.pendingOpens.delete(entry.dirName);
        return record;
      },
      (err) => {
        this.pendingOpens.delete(entry.dirName);
        throw err;
      },
    );
    this.pendingOpens.set(entry.dirName, tracked);
    return tracked;
  }

  private async doOpen(entry: RegistryEntry, waitBudgetMs?: number): Promise<ProjectRecord> {
    const projectRoot = `/${storageScope()}projects/${entry.dirName}`;
    const storeKeyPrefix = `${storageScope()}projects/${entry.dirName}`;
    const fsPort = await OpfsFsPort.open(storeKeyPrefix);
    const handle = await openProject(this.host.ctx, {
      projectRoot,
      projectName: entry.name,
      runConfig: this.fanout.defaults(),
      storage: {
        fsPort,
        sessionStoreFactory: (ctx) => {
          const store = new LazySessionStore(
            `${storeKeyPrefix}/${ctx.relAgentDir}`,
            ctx.agentId,
            ctx.logger,
            ctx.onSessionChange,
          );
          this.storeLoads.track(entry.dirName, store.ready);
          return store;
        },
        memoryStoreFactory: (ctx) =>
          new LazyMemoryStore(`${storeKeyPrefix}/${ctx.relAgentDir}`, fsPort, ctx.logger),
      },
    });
    let rpc: RpcRegistry;
    let projectId: string;
    let record: ProjectRecord;
    try {
      rpc = await attachProjectRpc(handle, {
        chatHub: this.chatHub,
        groups: this.groups,
        channels: this.channels,
      });
      projectId = handle.project.projectId;
      if (this.records.has(projectId)) {
        const newId = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
        await handle.project.regenerateProjectId(newId);
        this.logger.warn({ originalId: projectId, newId }, "project id conflict, regenerated");
        projectId = newId;
      }
      record = { projectId, entry: { ...entry, id: projectId }, handle, rpc };

      const prewarmSessionStore = (profile: { id: string }): void => {
        void handle.agents.get(profile.id)?.sessions;
      };
      handle.ctx.on("agent/created", prewarmSessionStore);
      handle.ctx.on("agent/updated", prewarmSessionStore);
      for (const profile of handle.agents.list()) prewarmSessionStore(profile);
      if ((await this.storeLoads.wait(entry.dirName, waitBudgetMs)) === "timeout") {
        this.logger.warn({ dirName: entry.dirName }, "project stores are still loading, opening the project anyway");
      }

      record.entry.lastOpened = new Date().toISOString();
      const persistedIndex = this.entries.findIndex((candidate) => candidate.dirName === entry.dirName);
      if (persistedIndex >= 0) {
        this.entries[persistedIndex] = record.entry;
        await this.persist();
      }
    } catch (err) {
      await handle.fiber.dispose();
      throw err;
    }
    this.records.set(projectId, record);
    return record;
  }

  get(projectId: string): ProjectRecord | undefined {
    return this.records.get(projectId);
  }

  has(projectId: string): boolean {
    return this.records.has(projectId);
  }

  list(): string[] {
    return [...this.records.keys()];
  }

  listRecords(): ProjectRecord[] {
    return [...this.records.values()];
  }

  private toProjectInfo(record: ProjectRecord): RpcProjectInfo {
    return {
      id: record.projectId,
      name: record.entry.name,
      rootPath: record.handle.project.rootPath,
      lastOpened: record.entry.lastOpened,
    };
  }

  listInfo(): RpcProjectInfo[] {
    return [...this.records.values()]
      .map((record) => this.toProjectInfo(record))
      .sort((a, b) => (b.lastOpened ?? "").localeCompare(a.lastOpened ?? ""));
  }

  getInfo(projectId: string): RpcProjectInfo | undefined {
    const record = this.records.get(projectId);
    return record ? this.toProjectInfo(record) : undefined;
  }

  async remove(projectId: string): Promise<void> {
    const record = this.records.get(projectId);
    if (!record) {
      this.entries = this.entries.filter((entry) => entry.id !== projectId);
      await this.persist();
      return;
    }
    const { dirName } = record.entry;
    const existing = this.removing.get(dirName);
    if (existing) return existing;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    this.removing.set(dirName, barrier);
    try {
      this.records.delete(projectId);
      this.entries = this.entries.filter((entry) => entry.id !== projectId);
      const write = await this.persist().then(
        () => ({ ok: true as const, err: undefined }),
        (err: unknown) => ({ ok: false as const, err }),
      );
      try {
        await closeProject(record.handle, this.chatHub, this.rpcLogger);
      } catch (closeErr) {
        if (write.ok) throw closeErr;
        this.logger.error({ projectId, err: closeErr }, "project close failed after a failed registry write");
      }
      if (!write.ok) throw write.err;
    } finally {
      releaseBarrier();
      if (this.removing.get(dirName) === barrier) {
        this.removing.delete(dirName);
      }
      this.storeLoads.forget(dirName);
    }
  }

  async removeAll(): Promise<void> {
    const ids = this.list();
    const results = await Promise.allSettled(ids.map((id) => this.remove(id)));
    for (const [index, result] of results.entries()) {
      if (result.status === "rejected") {
        this.logger.error({ projectId: ids[index], err: result.reason }, "failed to remove project");
      }
    }
  }
}
