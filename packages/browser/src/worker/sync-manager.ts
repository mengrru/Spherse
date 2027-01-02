import {
  RpcErrorCode,
  type SyncBusEvent,
  type SyncConflictChoiceContract,
  type SyncListCloudSpacesResponse,
  type SyncPullCloudSpaceResponse,
  type SyncResolveConflictResponse,
  type SyncStatusSnapshotContract,
} from "@spherse/contracts";
import type { SyncBusSource } from "@spherse/rpc/bus";
import { RpcAppError, type RpcLogger } from "@spherse/rpc/host";
import type { SyncAppPort, SyncProjectPort } from "@spherse/rpc/methods";
import {
  SpaceSyncEngine,
  type CloudSyncClient,
  type PathMutex,
  type SyncStateStore,
} from "@spherse/sync";
import { OpfsSyncStateStore } from "./opfs-sync-state-store.js";
import type { CloudSpacePreHydrateTarget, ProjectRecord } from "./registry.js";

const DEFAULT_FS_DEBOUNCE_MS = 3_000;
const DEFAULT_IDLE_POLL_MS = 60_000;
const DEFAULT_FOREGROUND_RESUME_COOLDOWN_MS = 15_000;

interface ManagedProjectSync {
  readonly projectId: string;
  readonly dirName: string;
  readonly record: ProjectRecord;
  readonly engine: SpaceSyncEngine;
  unwatchFs: (() => void) | null;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  pollTimer: ReturnType<typeof setInterval> | null;
}

export interface BrowserSyncManagerOptions {
  readonly cloudClient: CloudSyncClient;
  readonly logger: RpcLogger;
  readonly getProjectRecord: (projectId: string) => ProjectRecord | undefined;
  readonly createFromCloudSpace: (
    baseName: string,
    preHydrate: (target: CloudSpacePreHydrateTarget) => Promise<void>,
  ) => Promise<SyncPullCloudSpaceResponse>;
  readonly createStateStore?: (dirName: string) => SyncStateStore;
  readonly debounceMs?: number;
  readonly pollIntervalMs?: number;
  readonly foregroundResumeCooldownMs?: number;
  readonly now?: () => number;
}

function createStagingPathMutex(): PathMutex {
  const chains = new Map<string, Promise<void>>();
  return {
    async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
      const prev = chains.get(key) ?? Promise.resolve();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const next = prev.then(() => gate);
      chains.set(key, next);
      await prev;
      try {
        return await fn();
      } finally {
        release();
        if (chains.get(key) === next) {
          chains.delete(key);
        }
      }
    },
  };
}

export class BrowserSyncManager {
  private readonly cloudClient: CloudSyncClient;
  private readonly logger: RpcLogger;
  private readonly getProjectRecord: (projectId: string) => ProjectRecord | undefined;
  private readonly createFromCloudSpace: (
    baseName: string,
    preHydrate: (target: CloudSpacePreHydrateTarget) => Promise<void>,
  ) => Promise<SyncPullCloudSpaceResponse>;
  private readonly createStateStore: (dirName: string) => SyncStateStore;
  private readonly debounceMs: number;
  private readonly pollIntervalMs: number;
  private readonly foregroundResumeCooldownMs: number;
  private readonly now: () => number;

  private readonly managed = new Map<string, ManagedProjectSync>();
  private readonly attaching = new Map<string, Promise<ManagedProjectSync>>();
  private readonly detachedProjectIds = new Set<string>();
  private readonly drainingByDir = new Map<string, Set<Promise<void>>>();
  private readonly inFlightPulls = new Map<string, Promise<SyncPullCloudSpaceResponse>>();
  private readonly busListeners = new Map<string, Set<(event: SyncBusEvent) => void>>();
  private authenticated = false;
  private lastForegroundResumeAt = -Infinity;
  private disposed = false;

  constructor(options: BrowserSyncManagerOptions) {
    this.cloudClient = options.cloudClient;
    this.logger = options.logger;
    this.getProjectRecord = options.getProjectRecord;
    this.createFromCloudSpace = options.createFromCloudSpace;
    this.createStateStore =
      options.createStateStore ?? ((dirName) => new OpfsSyncStateStore(dirName));
    this.debounceMs = options.debounceMs ?? DEFAULT_FS_DEBOUNCE_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_IDLE_POLL_MS;
    this.foregroundResumeCooldownMs =
      options.foregroundResumeCooldownMs ?? DEFAULT_FOREGROUND_RESUME_COOLDOWN_MS;
    this.now = options.now ?? (() => Date.now());
  }

  attachProject(
    record: ProjectRecord,
    options?: { skipAutoSync?: boolean },
  ): Promise<ManagedProjectSync> {
    const projectId = record.projectId;
    const existing = this.managed.get(projectId);
    if (existing) return Promise.resolve(existing);
    const inFlight = this.attaching.get(projectId);
    if (inFlight) return inFlight;

    this.detachedProjectIds.delete(projectId);

    const task = (async (): Promise<ManagedProjectSync> => {
      let entryRef: ManagedProjectSync | null = null;
      const stateStore = this.createStateStore(record.entry.dirName);
      const engine = new SpaceSyncEngine({
        fsPort: record.fsPort,
        fileWriteMutex: record.handle.project.fileWriteMutex,
        stateStore,
        cloudClient: this.cloudClient,
        reloadHooks: {
          getLocalProjectId: () => record.handle.project.projectId,
          getProjectName: () => record.handle.project.getName(),
          applySyncedProjectConfig: async (canonicalYaml) => {
            await record.handle.project.applySyncedConfig(canonicalYaml);
          },
          reconcileAgents: async () => {
            await record.handle.agents.reconcileFromDisk();
          },
          reloadAgentMemory: async (slug) => {
            const memory = record.handle.ctx.get("memory");
            if (!memory) return;
            const agent = record.handle.agents.list().find((a) => a.slug === slug);
            if (agent) {
              await memory.reloadAgent(agent.id);
            }
          },
          onPulledPaths: (paths) => {
            if (paths.length === 0) return;
            this.emitBus(projectId, {
              type: "pulled",
              payload: {
                paths: [...paths],
                headRevision: engine.getStatus().lastSyncedRevision,
              },
            });
          },
        },
        onStatusChange: (status) => {
          this.emitBus(projectId, { type: "status", payload: status });
          if (entryRef && this.managed.get(projectId) === entryRef) {
            this.refreshWatchAndPolling(entryRef);
          }
        },
      });

      const entry: ManagedProjectSync = {
        projectId,
        dirName: record.entry.dirName,
        record,
        engine,
        unwatchFs: null,
        debounceTimer: null,
        pollTimer: null,
      };
      entryRef = entry;

      await engine.init();

      if (this.disposed || this.detachedProjectIds.has(projectId)) {
        engine.abort();
        throw new Error(`Project "${projectId}" detached during sync attach`);
      }

      this.managed.set(projectId, entry);
      record.handle.ctx.effect(() => () => {
        this.detachProject(projectId);
      });
      this.refreshWatchAndPolling(entry);
      if (!options?.skipAutoSync && this.authenticated && this.isAutoSyncEligible(entry)) {
        this.triggerBackgroundSync(entry);
      }
      return entry;
    })();

    this.attaching.set(projectId, task);
    void task.finally(() => {
      if (this.attaching.get(projectId) === task) {
        this.attaching.delete(projectId);
      }
    });
    return task;
  }

  detachProject(projectId: string): void {
    this.detachedProjectIds.add(projectId);
    const entry = this.managed.get(projectId);
    if (!entry) return;
    this.managed.delete(projectId);
    this.stopWatchAndPolling(entry);
    const drain = entry.engine.abortAndWait().catch(() => undefined);
    this.trackDirDrain(entry.dirName, drain);
  }

  async drainDir(dirName: string): Promise<void> {
    await this.waitForAllAttaching();
    for (const entry of [...this.managed.values()]) {
      if (entry.dirName === dirName) {
        this.detachProject(entry.projectId);
      }
    }
    const pending = this.drainingByDir.get(dirName);
    if (pending && pending.size > 0) {
      await Promise.allSettled([...pending]);
    }
  }

  setAuthenticated(authenticated: boolean): void {
    if (this.disposed) return;
    const prev = this.authenticated;
    this.authenticated = authenticated;
    for (const entry of this.managed.values()) {
      this.refreshWatchAndPolling(entry);
      if (!authenticated) {
        if (entry.debounceTimer) {
          clearTimeout(entry.debounceTimer);
          entry.debounceTimer = null;
        }
        entry.engine.abort();
      } else if (!prev && this.isAutoSyncEligible(entry)) {
        this.triggerBackgroundSync(entry);
      }
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const allDrains: Array<Promise<void>> = [];
    for (const projectId of [...this.managed.keys()]) {
      this.detachProject(projectId);
    }
    for (const pending of this.attaching.values()) {
      allDrains.push(pending.then(() => undefined, () => undefined));
    }
    for (const set of this.drainingByDir.values()) {
      for (const drain of set) {
        allDrains.push(drain);
      }
    }
    await Promise.allSettled(allDrains);
    this.busListeners.clear();
  }

  asProjectPort(): SyncProjectPort {
    return {
      getStatus: async (projectId) => {
        const entry = await this.requireEntry(projectId);
        return entry.engine.getStatus();
      },
      enable: async (projectId, spaceName) => {
        const entry = await this.requireEntry(projectId);
        const result = await entry.engine.bindNewSpace(spaceName);
        this.refreshWatchAndPolling(entry);
        return result;
      },
      bind: async (projectId, cloudSpaceId) => {
        const entry = await this.requireEntry(projectId);
        const result = await entry.engine.bindExistingSpace(cloudSpaceId);
        this.refreshWatchAndPolling(entry);
        return result;
      },
      unbind: async (projectId) => {
        const entry = await this.requireEntry(projectId);
        await entry.engine.unbind();
        this.refreshWatchAndPolling(entry);
      },
      deleteCloudSpace: async (projectId) => {
        const entry = await this.requireEntry(projectId);
        await entry.engine.deleteCloudSpaceAndUnbind();
        this.refreshWatchAndPolling(entry);
      },
      syncNow: async (projectId) => {
        const entry = await this.requireEntry(projectId);
        const result = await entry.engine.syncNow();
        this.refreshWatchAndPolling(entry);
        return result;
      },
      resolveConflict: async (
        projectId: string,
        canonicalPath: string,
        choice: SyncConflictChoiceContract,
      ): Promise<SyncResolveConflictResponse> => {
        const entry = await this.requireEntry(projectId);
        const result = await entry.engine.resolveConflict(canonicalPath, choice);
        const status: SyncStatusSnapshotContract = entry.engine.getStatus();
        return {
          resolved: result !== null,
          status,
          ...(result ? { result } : {}),
        };
      },
    };
  }

  asAppPort(): SyncAppPort {
    return {
      listCloudSpaces: async (): Promise<SyncListCloudSpacesResponse> => {
        await this.waitForAllAttaching();
        const res = await this.cloudClient.listSpaces();
        const boundProjects: Record<string, string> = {};
        for (const entry of this.managed.values()) {
          const cloudSpaceId = entry.engine.getStatus().cloudSpaceId;
          if (cloudSpaceId) {
            boundProjects[cloudSpaceId] = entry.projectId;
          }
        }
        return {
          ...res,
          boundProjects,
        };
      },
      pullCloudSpace: async (cloudSpaceId: string): Promise<SyncPullCloudSpaceResponse> => {
        const activePull = this.inFlightPulls.get(cloudSpaceId);
        if (activePull) return activePull;

        const pullTask = (async (): Promise<SyncPullCloudSpaceResponse> => {
          await this.waitForAllAttaching();
          for (const entry of this.managed.values()) {
            if (entry.engine.getStatus().cloudSpaceId === cloudSpaceId) {
              const existing = this.getProjectRecord(entry.projectId);
              if (existing) {
                await entry.engine.syncNow().catch((err) => {
                  this.logger.warn(
                    { err, cloudSpaceId, projectId: entry.projectId },
                    "sync failed on existing bound space",
                  );
                });
                return {
                  projectId: existing.projectId,
                  projectRoot: existing.handle.project.rootPath,
                  name: existing.handle.project.getName(),
                };
              }
            }
          }

          const detail = await this.cloudClient.getSpace(cloudSpaceId);
          return this.createFromCloudSpace(detail.space.name, async (target) => {
            const stagingStateStore = this.createStateStore(target.dirName);
            const stagingEngine = new SpaceSyncEngine({
              fsPort: target.fsPort,
              fileWriteMutex: createStagingPathMutex(),
              stateStore: stagingStateStore,
              cloudClient: this.cloudClient,
              reloadHooks: {
                getLocalProjectId: () => target.localProjectId,
                getProjectName: () => target.displayName,
              },
            });
            await stagingEngine.bindExistingSpace(cloudSpaceId);
          });
        })();

        this.inFlightPulls.set(cloudSpaceId, pullTask);
        try {
          return await pullTask;
        } finally {
          if (this.inFlightPulls.get(cloudSpaceId) === pullTask) {
            this.inFlightPulls.delete(cloudSpaceId);
          }
        }
      },
      onForegroundResume: async (): Promise<void> => {
        if (this.disposed || !this.authenticated) return;
        const nowMs = this.now();
        if (
          this.foregroundResumeCooldownMs > 0 &&
          nowMs - this.lastForegroundResumeAt < this.foregroundResumeCooldownMs
        ) {
          return;
        }
        this.lastForegroundResumeAt = nowMs;
        await this.waitForAllAttaching();
        const tasks: Array<Promise<unknown>> = [];
        for (const entry of this.managed.values()) {
          if (this.isAutoSyncEligible(entry)) {
            tasks.push(
              entry.engine.syncNow().catch((err) => {
                this.logger.warn(
                  { err, projectId: entry.projectId },
                  "background foreground-resume sync failed",
                );
              }),
            );
          }
        }
        await Promise.allSettled(tasks);
      },
    };
  }

  asBusSource(): SyncBusSource {
    return {
      subscribe: (projectId, listener) => {
        let listeners = this.busListeners.get(projectId);
        if (!listeners) {
          listeners = new Set();
          this.busListeners.set(projectId, listeners);
        }
        listeners.add(listener);
        return () => {
          const current = this.busListeners.get(projectId);
          if (!current) return;
          current.delete(listener);
          if (current.size === 0) {
            this.busListeners.delete(projectId);
          }
        };
      },
    };
  }

  private async waitForAllAttaching(): Promise<void> {
    if (this.attaching.size === 0) return;
    await Promise.allSettled([...this.attaching.values()]);
  }

  private trackDirDrain(dirName: string, drain: Promise<void>): void {
    let set = this.drainingByDir.get(dirName);
    if (!set) {
      set = new Set();
      this.drainingByDir.set(dirName, set);
    }
    set.add(drain);
    void drain.finally(() => {
      const current = this.drainingByDir.get(dirName);
      if (!current) return;
      current.delete(drain);
      if (current.size === 0) {
        this.drainingByDir.delete(dirName);
      }
    });
  }

  private async requireEntry(projectId: string): Promise<ManagedProjectSync> {
    const existing = this.managed.get(projectId);
    if (existing) return existing;
    const inFlight = this.attaching.get(projectId);
    if (inFlight) return inFlight;
    const record = this.getProjectRecord(projectId);
    if (!record) {
      throw new RpcAppError(RpcErrorCode.AppNotFound, `Project not found: ${projectId}`);
    }
    return this.attachProject(record, { skipAutoSync: true });
  }

  private isAutoSyncEligible(entry: ManagedProjectSync): boolean {
    const status = entry.engine.getStatus();
    return (
      status.cloudSpaceId !== null &&
      status.phase !== "paused_deleted" &&
      status.phase !== "paused_forbidden"
    );
  }

  private scheduleDebouncedSync(entry: ManagedProjectSync): void {
    if (entry.debounceTimer) {
      clearTimeout(entry.debounceTimer);
    }
    entry.debounceTimer = setTimeout(() => {
      entry.debounceTimer = null;
      if (this.disposed || !this.authenticated) return;
      if (this.isAutoSyncEligible(entry)) {
        this.triggerBackgroundSync(entry);
      }
    }, this.debounceMs);
  }

  private stopWatchAndPolling(entry: ManagedProjectSync): void {
    if (entry.debounceTimer) {
      clearTimeout(entry.debounceTimer);
      entry.debounceTimer = null;
    }
    if (entry.pollTimer) {
      clearInterval(entry.pollTimer);
      entry.pollTimer = null;
    }
    if (entry.unwatchFs) {
      try {
        entry.unwatchFs();
      } catch {
        void 0;
      }
      entry.unwatchFs = null;
    }
  }

  private refreshWatchAndPolling(entry: ManagedProjectSync): void {
    const eligible = !this.disposed && this.isAutoSyncEligible(entry);
    if (!eligible) {
      this.stopWatchAndPolling(entry);
      return;
    }

    if (!entry.unwatchFs) {
      const disposeFsWatch = entry.record.handle.ctx.on("fs/changed", (ev) => {
        if (this.disposed || !this.authenticated) return;
        if (!this.isAutoSyncEligible(entry)) return;
        void entry.engine
          .shouldTriggerSyncForFsEvent(ev)
          .then((shouldTrigger) => {
            if (!shouldTrigger || this.disposed || !this.authenticated) return;
            this.scheduleDebouncedSync(entry);
          })
          .catch(() => undefined);
      });
      entry.unwatchFs = () => {
        void disposeFsWatch();
      };
    }

    if (!this.authenticated || this.pollIntervalMs <= 0) {
      if (entry.pollTimer) {
        clearInterval(entry.pollTimer);
        entry.pollTimer = null;
      }
      return;
    }

    if (!entry.pollTimer) {
      entry.pollTimer = setInterval(() => {
        if (this.disposed || !this.authenticated) return;
        if (this.isAutoSyncEligible(entry)) {
          this.triggerBackgroundSync(entry);
        }
      }, this.pollIntervalMs);
    }
  }

  private triggerBackgroundSync(entry: ManagedProjectSync): void {
    void entry.engine.syncNow().catch((err) => {
      this.logger.warn({ err, projectId: entry.projectId }, "background cloud sync failed");
    });
  }

  private emitBus(projectId: string, event: SyncBusEvent): void {
    const listeners = this.busListeners.get(projectId);
    if (!listeners || listeners.size === 0) return;
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch (err) {
        this.logger.warn({ err, projectId }, "sync bus listener failed");
      }
    }
  }
}
