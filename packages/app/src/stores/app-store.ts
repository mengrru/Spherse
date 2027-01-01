import { create, type StoreApi } from "zustand";
import { getLastRoute, setLastRoute } from "../lib/localstorage/last-route";
import type { HostBridge } from "../lib/host-bridge";
import {
  disposeOtherSharedRpcClients,
  reconnectSharedRpcClientIfNeeded,
} from "../lib/rpc/shared";

export interface ConnectionConfig {
  baseUrl: string;
  accessToken: string | null;
}

export interface ProjectState {
  id: string;
  path: string;
  name: string;
  lastRoute?: string;
  lastOpened: string;
}

export interface StartupRestoreError {
  readonly kind: "timeout" | "failed";
  readonly message: string;
}

interface RestoreReadyResult {
  readonly activeProjectId: string | null;
  readonly projects: ReadonlyMap<string, ProjectState>;
}

interface RestoreProjectsOptions {
  initialGate?: boolean;
  recordRestoreError?: boolean;
  onBeforeRestore?: (connection: ConnectionConfig) => Promise<void>;
  onBeforeReady?: (
    connection: ConnectionConfig,
    result: RestoreReadyResult,
  ) => Promise<void>;
  onBeforeError?: (error: unknown) => Promise<void>;
}

interface AppStore {
  connection: ConnectionConfig;
  projects: Map<string, ProjectState>;
  activeProjectId: string | null;
  initializing: boolean;
  restoreError: StartupRestoreError | null;
  restoreProjects: (bridge: HostBridge, opts?: RestoreProjectsOptions) => Promise<string | null>;
  refreshProjects: (bridge: HostBridge) => Promise<void>;
  refreshConnection: (bridge: HostBridge) => Promise<void>;
  openProject: (bridge: HostBridge) => Promise<string | null>;
  openProjectAtPath: (bridge: HostBridge, projectRoot: string) => Promise<string | null>;
  closeProject: (bridge: HostBridge, projectId: string) => Promise<string | null>;
  commitDeletedProject: (bridge: HostBridge, projectId: string) => Promise<string | null>;
  openProjectFolder: (bridge: HostBridge, projectId: string) => Promise<void>;
  setActiveProject: (bridge: HostBridge, projectId: string | null) => Promise<void>;
  setProjectName: (projectId: string, name: string) => void;
  setProjectLastRoute: (projectId: string, route: string) => Promise<void>;
}

function findProjectIdByPath(projects: Map<string, ProjectState>, projectPath: string): string | null {
  for (const project of projects.values()) {
    if (project.path === projectPath) return project.id;
  }
  return null;
}

function selectMostRecentlyOpenedProjectId(projects: Map<string, ProjectState>): string | null {
  let best: ProjectState | null = null;
  for (const candidate of projects.values()) {
    if (!best || candidate.lastOpened.localeCompare(best.lastOpened) > 0) {
      best = candidate;
    }
  }
  return best?.id ?? null;
}

type StoreSetter = StoreApi<AppStore>["setState"];
type StoreGetter = StoreApi<AppStore>["getState"];

async function fetchConnection(bridge: HostBridge): Promise<ConnectionConfig> {
  const baseUrl = await bridge.getServerBaseUrl();
  const accessToken = (await bridge.getServerAccessToken?.()) ?? null;
  return { baseUrl, accessToken };
}

function connectionEquals(a: ConnectionConfig, b: ConnectionConfig): boolean {
  return a.baseUrl === b.baseUrl && a.accessToken === b.accessToken;
}

function syncSharedRpcForConnectionChange(next: ConnectionConfig): void {
  disposeOtherSharedRpcClients(next.baseUrl);
  if (next.baseUrl) {
    reconnectSharedRpcClientIfNeeded(next.baseUrl, next.accessToken);
  }
}

async function registerProject(
  set: StoreSetter,
  get: StoreGetter,
  bridge: HostBridge,
  projectId: string,
  projectPath: string,
  projectName?: string,
): Promise<void> {
  const name =
    projectName?.trim() ||
    projectPath.split(/[\\/]/).filter(Boolean).pop() ||
    projectPath;
  const projects = new Map(get().projects);
  projects.set(projectId, {
    id: projectId,
    path: projectPath,
    name,
    lastOpened: new Date().toISOString(),
  });
  set({ projects, activeProjectId: projectId });
  await bridge.desktopProject?.addOpenProject(projectId, projectPath, name);
  await bridge.project.setLastActiveProject(projectId);
}

function classifyRestoreError(err: unknown): StartupRestoreError {
  const message = err instanceof Error ? err.message : String(err);
  const name = (err as { name?: unknown } | null)?.name;
  const isTimeout = name === "TimeoutError" || /timeout|timed out/i.test(message);
  return { kind: isTimeout ? "timeout" : "failed", message };
}

let restoreSeq = 0;
let pendingInitialGate = false;

export const useAppStore = create<AppStore>((set, get) => ({
  connection: { baseUrl: "", accessToken: null },
  projects: new Map(),
  activeProjectId: null,
  initializing: true,
  restoreError: null,

  async restoreProjects(bridge, opts) {
    const seq = ++restoreSeq;
    const initialGate = opts?.initialGate !== false;
    const recordRestoreError = opts?.recordRestoreError === true;
    if (initialGate) {
      pendingInitialGate = true;
      set(recordRestoreError ? { initializing: true, restoreError: null } : { initializing: true });
    }
    let resolvedConnection: ConnectionConfig | null = null;
    try {
      const connection = await fetchConnection(bridge);
      if (seq !== restoreSeq) return null;
      resolvedConnection = connection;
      if (!connection.baseUrl) {
        if (opts?.onBeforeReady) {
          await opts
            .onBeforeReady(connection, {
              activeProjectId: null,
              projects: new Map(),
            })
            .catch(() => {});
          if (seq !== restoreSeq) return null;
        }
        const releaseGate = initialGate || pendingInitialGate;
        pendingInitialGate = false;
        set((state) => ({
          ...(releaseGate ? { initializing: false } : {}),
          ...(state.restoreError !== null ? { restoreError: null } : {}),
          ...(connectionEquals(state.connection, connection) ? {} : { connection }),
        }));
        syncSharedRpcForConnectionChange(connection);
        return null;
      }
      if (opts?.onBeforeRestore) {
        await opts.onBeforeRestore(connection);
        if (seq !== restoreSeq) return null;
      }
      const restored = await bridge.project.restoreProjects();
      if (seq !== restoreSeq) return null;
      const projects = new Map<string, ProjectState>();

      for (const { id, path, name, lastOpened } of restored) {
        projects.set(id, {
          id,
          path,
          name,
          lastRoute: getLastRoute(id) ?? undefined,
          lastOpened,
        });
      }

      const lastActiveId = await bridge.project.getLastActiveProject();
      if (seq !== restoreSeq) return null;
      const fallbackId = projects.keys().next().value ?? null;
      const nextActiveId = lastActiveId && projects.has(lastActiveId) ? lastActiveId : fallbackId;
      if (opts?.onBeforeReady) {
        await opts
          .onBeforeReady(connection, {
            activeProjectId: nextActiveId,
            projects,
          })
          .catch(() => {});
        if (seq !== restoreSeq) return null;
      }
      const releaseGate = initialGate || pendingInitialGate;
      pendingInitialGate = false;
      set({
        connection,
        projects,
        activeProjectId: nextActiveId,
        restoreError: null,
        ...(releaseGate ? { initializing: false } : {}),
      });
      syncSharedRpcForConnectionChange(connection);
      return nextActiveId;
    } catch (err) {
      if (seq !== restoreSeq) {
        throw err;
      }
      const releaseGate = initialGate || pendingInitialGate;
      pendingInitialGate = false;
      if (recordRestoreError) {
        const restoreError = classifyRestoreError(err);
        const keptConnection =
          resolvedConnection !== null &&
          resolvedConnection.baseUrl !== "" &&
          get().connection.baseUrl === ""
            ? resolvedConnection
            : null;
        set({
          ...(releaseGate ? { initializing: false } : {}),
          restoreError,
          ...(keptConnection ? { connection: keptConnection } : {}),
        });
        if (keptConnection) {
          syncSharedRpcForConnectionChange(keptConnection);
        }
      } else if (releaseGate) {
        if (opts?.onBeforeError) {
          await opts.onBeforeError(err).catch(() => {});
          if (seq !== restoreSeq) throw err;
        }
        set({ initializing: false });
      }
      throw err;
    }
  },

  /**
   * Runtime (non-startup) refresh of the project list: merges the latest
   * snapshot into the existing map without flipping `initializing` (no
   * full-screen loading flash) and without disturbing the active project
   * unless it disappeared. Projects registered locally after the fetch
   * started (concurrent openProject) are kept so an in-flight snapshot
   * cannot undo them. Connection config is refreshed as a side effect so
   * baseUrl/token snapshots follow localStorage changes. Throws on fetch
   * failure so callers can surface a toast; state is left untouched then.
   */
  async refreshProjects(bridge: HostBridge) {
    const fetchStartedAt = Date.now();
    const connection = await fetchConnection(bridge);
    if (!connection.baseUrl) {
      set((state) => ({
        ...(state.restoreError !== null ? { restoreError: null } : {}),
        ...(connectionEquals(state.connection, connection) ? {} : { connection }),
      }));
      syncSharedRpcForConnectionChange(connection);
      return;
    }
    const restored = await bridge.project.restoreProjects();
    const activeBefore = get().activeProjectId;
    set((state) => {
      const projects = new Map<string, ProjectState>();
      for (const { id, path, name, lastOpened } of restored) {
        const prev = state.projects.get(id);
        projects.set(id, {
          id,
          path,
          name,
          lastRoute: prev?.lastRoute ?? getLastRoute(id) ?? undefined,
          lastOpened,
        });
      }
      // Keep projects registered locally while the fetch was in flight so an
      // in-flight snapshot cannot drop a just-opened project.
      for (const [id, local] of state.projects) {
        if (!projects.has(id) && new Date(local.lastOpened).getTime() >= fetchStartedAt) {
          projects.set(id, local);
        }
      }
      let activeProjectId = state.activeProjectId;
      if (activeProjectId !== null && !projects.has(activeProjectId)) {
        // Fall back to the most recently opened project (server list order).
        activeProjectId = projects.keys().next().value ?? null;
      }
      return {
        projects,
        activeProjectId,
        restoreError: null,
        ...(connectionEquals(state.connection, connection) ? {} : { connection }),
      };
    });
    syncSharedRpcForConnectionChange(connection);
    const active = get().activeProjectId;
    if (active !== activeBefore) {
      try {
        if (active !== null) {
          await bridge.project.setLastActiveProject(active);
        } else {
          await bridge.project.clearLastActiveProject?.();
        }
      } catch (err) {
        console.warn("[app-store] failed to persist last active project:", err);
      }
    }
  },

  async refreshConnection(bridge) {
    const connection = await fetchConnection(bridge);
    set((state) => (connectionEquals(state.connection, connection) ? {} : { connection }));
    syncSharedRpcForConnectionChange(connection);
  },

  async openProject(bridge) {
    const dir = (await bridge.desktopProject?.selectDirectory()) ?? null;
    if (!dir) return null;
    return get().openProjectAtPath(bridge, dir);
  },

  async openProjectAtPath(bridge, projectRoot) {
    const existing = findProjectIdByPath(get().projects, projectRoot);
    if (existing) {
      await get().setActiveProject(bridge, existing);
      return existing;
    }

    const result = await bridge.desktopProject?.openProject(projectRoot);
    if (!result) return null;
    await registerProject(set, get, bridge, result.projectId, projectRoot, result.name);
    return result.projectId;
  },

  async closeProject(bridge, projectId) {
    const project = get().projects.get(projectId);
    if (!project) return get().activeProjectId;

    await bridge.desktopProject?.closeProject(projectId, project.path);

    let nextActiveId: string | null = get().activeProjectId;
    set((state) => {
      const projects = new Map(state.projects);
      projects.delete(projectId);

      if (state.activeProjectId === projectId) {
        const remaining = [...projects.keys()];
        nextActiveId = remaining.length > 0 ? remaining[remaining.length - 1] : null;
      }

      return {
        projects,
        activeProjectId: nextActiveId,
      };
    });

    if (nextActiveId) {
      try {
        await bridge.project.setLastActiveProject(nextActiveId);
      } catch (err) {
        console.warn("[app-store] failed to persist last active project:", err);
      }
    }

    return nextActiveId;
  },

  async commitDeletedProject(bridge, projectId) {
    const snapshot = get();
    const previewProjects = new Map(snapshot.projects);
    previewProjects.delete(projectId);
    const activeWasDeleted = snapshot.activeProjectId === projectId;
    const previewNextActiveId = activeWasDeleted
      ? selectMostRecentlyOpenedProjectId(previewProjects)
      : snapshot.activeProjectId;

    if (activeWasDeleted) {
      try {
        if (previewNextActiveId) {
          await bridge.project.setLastActiveProject(previewNextActiveId);
        } else {
          await bridge.project.clearLastActiveProject?.();
        }
      } catch (err) {
        console.warn("[app-store] failed to persist last active project:", err);
      }
    }

    let nextActiveId: string | null = get().activeProjectId;
    set((state) => {
      const projects = new Map(state.projects);
      projects.delete(projectId);
      if (state.activeProjectId === projectId) {
        nextActiveId = selectMostRecentlyOpenedProjectId(projects);
      } else {
        nextActiveId = state.activeProjectId;
      }
      return {
        projects,
        activeProjectId: nextActiveId,
      };
    });

    return nextActiveId;
  },

  async openProjectFolder(bridge, projectId) {
    const project = get().projects.get(projectId);
    if (!project) return;
    await bridge.desktopProject?.openProjectFolder(project.path);
  },

  async setActiveProject(bridge, projectId) {
    if (!projectId) {
      set({ activeProjectId: null });
      return;
    }
    const project = get().projects.get(projectId);
    set({ activeProjectId: project ? projectId : null });
    if (project) {
      await bridge.project.setLastActiveProject(projectId);
    }
  },

  setProjectName(projectId, name) {
    const project = get().projects.get(projectId);
    if (!project || project.name === name) return;
    set((state) => {
      const current = state.projects.get(projectId);
      if (!current || current.name === name) return {};
      const projects = new Map(state.projects);
      projects.set(projectId, { ...current, name });
      return { projects };
    });
  },

  async setProjectLastRoute(projectId, route) {
    const project = get().projects.get(projectId);
    if (!project || project.lastRoute === route) return;

    set((state) => {
      const current = state.projects.get(projectId);
      if (!current || current.lastRoute === route) return {};
      const projects = new Map(state.projects);
      projects.set(projectId, { ...current, lastRoute: route });
      return { projects };
    });

    setLastRoute(projectId, route);
  },
}));
