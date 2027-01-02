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
  type SyncStateStore,
} from "@spherse/sync";
import { OpfsSyncStateStore } from "./opfs-sync-state-store.js";
import type { ProjectRecord } from "./registry.js";

const DEFAULT_FS_DEBOUNCE_MS = 3_000;
const DEFAULT_IDLE_POLL_MS = 60_000;

interface ManagedProjectSync {
  readonly projectId: string;
  readonly dirName: string;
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
    hydrate: (record: ProjectRecord) => Promise<void>,
  ) => Promise<SyncPullCloudSpaceResponse>;
  readonly createStateStore?: (dirName: string) => SyncStateStore;
  readonly debounceMs?: number;
  readonly pollIntervalMs?: number;
}

export class BrowserSyncManager {
  private readonly cloudClient: CloudSyncClient;
  private readonly logger: RpcLogger;
  private readonly getProjectRecord: (projectId: string) => ProjectRecord | undefined;
  private readonly createFromCloudSpace: (
    baseName: string,
    hydrate: (record: ProjectRecord) => Promise<void>,
  ) => Promise<SyncPullCloudSpaceResponse>;
  private readonly createStateStore: (dirName: string) => SyncStateStore;
  private readonly debounceMs: number;
  private readonly pollIntervalMs: number;

  private readonly managed = new Map<string, ManagedProjectSync>();
  private readonly busListeners = new Map<string, Set<(event: SyncBusEvent) => void>>();
  private authenticated = false;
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
  }

  async attachProject(
    record: ProjectRecord,
    options?: { skipAutoSync?: boolean },
  ): Promise<ManagedProjectSync> {
    const existing = this.managed.get(record.projectId);
    if (existing) return existing;

    const projectId = record.projectId;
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
      },
    });

    const entry: ManagedProjectSync = {
      projectId,
      dirName: record.entry.dirName,
      engine,
      unwatchFs: null,
      debounceTimer: null,
      pollTimer: null,
    };

    this.managed.set(projectId, entry);

    try {
      await engine.init();
      const disposeFsWatch = record.handle.ctx.on("fs/changed", (ev) => {
        if (this.disposed || !this.authenticated) return;
        const status = entry.engine.getStatus();
        if (!status.cloudSpaceId) return;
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
      record.handle.ctx.effect(() => () => {
        this.detachProject(projectId);
      });
      this.refreshPolling(entry);
      if (!options?.skipAutoSync && this.authenticated && this.isAutoSyncEligible(entry)) {
        this.triggerBackgroundSync(entry);
      }
      return entry;
    } catch (err) {
      this.detachProject(projectId);
      throw err;
    }
  }

  detachProject(projectId: string): void {
    const entry = this.managed.get(projectId);
    if (!entry) return;
    this.managed.delete(projectId);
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
    entry.engine.abort();
  }

  setAuthenticated(authenticated: boolean): void {
    if (this.disposed) return;
    const prev = this.authenticated;
    this.authenticated = authenticated;
    for (const entry of this.managed.values()) {
      this.refreshPolling(entry);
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

  dispose(): void {
    this.disposed = true;
    for (const projectId of [...this.managed.keys()]) {
      this.detachProject(projectId);
    }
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
        this.refreshPolling(entry);
        return result;
      },
      bind: async (projectId, cloudSpaceId) => {
        const entry = await this.requireEntry(projectId);
        const result = await entry.engine.bindExistingSpace(cloudSpaceId);
        this.refreshPolling(entry);
        return result;
      },
      unbind: async (projectId) => {
        const entry = await this.requireEntry(projectId);
        await entry.engine.unbind();
        this.refreshPolling(entry);
      },
      deleteCloudSpace: async (projectId) => {
        const entry = await this.requireEntry(projectId);
        await entry.engine.deleteCloudSpaceAndUnbind();
        this.refreshPolling(entry);
      },
      syncNow: async (projectId) => {
        const entry = await this.requireEntry(projectId);
        const result = await entry.engine.syncNow();
        this.refreshPolling(entry);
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
        for (const entry of this.managed.values()) {
          if (entry.engine.getStatus().cloudSpaceId === cloudSpaceId) {
            const existing = this.getProjectRecord(entry.projectId);
            if (existing) {
              await entry.engine.syncNow().catch((err) => {
                this.logger.warn({ err, cloudSpaceId, projectId: entry.projectId }, "sync failed on existing bound space");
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
        return this.createFromCloudSpace(detail.space.name, async (record) => {
          const entry = await this.attachProject(record, { skipAutoSync: true });
          await entry.engine.bindExistingSpace(cloudSpaceId);
          this.refreshPolling(entry);
        });
      },
      onForegroundResume: async (): Promise<void> => {
        if (this.disposed || !this.authenticated) return;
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

  private async requireEntry(projectId: string): Promise<ManagedProjectSync> {
    const existing = this.managed.get(projectId);
    if (existing) return existing;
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

  private refreshPolling(entry: ManagedProjectSync): void {
    if (entry.pollTimer) {
      clearInterval(entry.pollTimer);
      entry.pollTimer = null;
    }
    if (this.disposed || !this.authenticated || this.pollIntervalMs <= 0) return;
    const status = entry.engine.getStatus();
    if (
      !status.cloudSpaceId ||
      status.phase === "paused_deleted" ||
      status.phase === "paused_forbidden"
    ) {
      return;
    }
    entry.pollTimer = setInterval(() => {
      if (this.disposed || !this.authenticated) return;
      if (this.isAutoSyncEligible(entry)) {
        this.triggerBackgroundSync(entry);
      }
    }, this.pollIntervalMs);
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
