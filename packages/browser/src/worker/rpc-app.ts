import {
  createAgentHost,
  NotFoundError,
  type AgentHost,
  type Logger,
  type ProjectExportMode,
} from "@spherse/core";
import {
  RpcConnectionHandler,
  RpcDispatcher,
  type RpcLogger,
} from "@spherse/rpc/host";
import { ChatSessionHub } from "@spherse/rpc/chat";
import {
  createProjectMarketplaceClient,
  createPromptMarketplaceClient,
  createSkillMarketplaceClient,
  type MarketplaceFetch,
} from "@spherse/rpc/marketplace";
import {
  agentsGroup,
  chatGroup,
  connectionGroup,
  contentGroup,
  dataGroup,
  debugGroup,
  marketplaceGroup,
  memoryGroup,
  sessionsGroup,
  settingsGlobalGroup,
  settingsProjectGroup,
  skillsGroup,
  skillsMarketplaceGroup,
  skillsMarketplaceInstallGroup,
  syncAppGroup,
  syncProjectGroup,
  triggersGroup,
  type ConnectionGroupConfig,
  type MarketplaceGroupConfig,
  type SettingsGlobalGroupConfig,
  type SkillsMarketplaceGroupConfig,
  type SkillsMarketplaceInstallGroupConfig,
  type SyncAppGroupConfig,
  type SyncProjectGroupConfig,
} from "@spherse/rpc/methods";
import {
  busAgentSessionChannels,
  busFsWatchChannel,
  busSyncChannel,
  busTriggerChannel,
  type SyncBusChannelConfig,
} from "@spherse/rpc/bus";
import {
  applyModelSettings,
  createModelSettingsPort,
  createModelSettingsStore,
  createRunConfigFanout,
} from "@spherse/rpc/model-settings";
import {
  assertDisjointMethodNames,
  attachAppRpc,
  createRpcBusSource,
  projectMethodIndex,
  type AnyRpcChannel,
  type AnyRpcGroup,
  type ProjectMethodIndex,
  type RpcBusSource,
  type RpcRegistry,
} from "@spherse/rpc/registry";
import {
  createHttpCloudSyncClient,
  type CloudSyncClient,
  type SyncStateStore,
} from "@spherse/sync";
import { BrowserProjectRegistry } from "./registry.js";
import { deleteOpfsSyncState } from "./opfs-sync-state-store.js";
import { BrowserSyncManager } from "./sync-manager.js";
import {
  attachmentsGroup,
  browserProjectsGroup,
  contentUploadGroup,
  type BrowserProjectsGroupConfig,
} from "./methods/index.js";
import { flushOpfsJsonWrites, readOpfsJson, storageScope, writeOpfsJson } from "./opfs-json.js";
import { consoleRpcLogger } from "./logger.js";
import { createCloudTokenProvider } from "./cloud-token-provider.js";
import {
  servePreviewResource,
  type OpfsPreviewResponse,
  type ReadOpfsPreviewOptions,
} from "../sandbox/opfs-preview.js";
import { exportProjectZipBytes, toStandaloneArrayBuffer } from "../project-export.js";
import {
  isWorkerEnvelopeToWorker,
  type WorkerBinFromWorker,
  type WorkerBinToWorker,
} from "./protocol.js";

export interface BrowserMarketplaceOptions {
  fetchFn?: MarketplaceFetch;
  skillManifestUrl?: string;
  projectManifestUrl?: string;
  promptBaseUrl?: string;
}

export interface BrowserRpcAppOptions {
  logger?: RpcLogger;
  appVersion?: string | null;
  marketplace?: BrowserMarketplaceOptions;
  cloudApiBaseUrl?: string;
  cloudFetchFn?: typeof fetch;
  cloudSyncClient?: CloudSyncClient;
  createSyncStateStore?: (dirName: string) => SyncStateStore;
  syncDebounceMs?: number;
  syncPollIntervalMs?: number;
  syncForegroundResumeCooldownMs?: number;
  syncNow?: () => number;
}

const MODEL_SETTINGS_FILE = `${storageScope()}spherse-model-settings.json`;

const APP_GROUPS: readonly AnyRpcGroup[] = [
  connectionGroup,
  chatGroup,
  settingsGlobalGroup,
  skillsMarketplaceGroup,
  marketplaceGroup,
  browserProjectsGroup,
];

const PROJECT_GROUPS: readonly AnyRpcGroup[] = [
  sessionsGroup,
  agentsGroup,
  memoryGroup,
  triggersGroup,
  contentGroup,
  dataGroup,
  settingsProjectGroup,
  debugGroup,
  skillsGroup,
  skillsMarketplaceInstallGroup,
  attachmentsGroup,
  contentUploadGroup,
];

const PROJECT_CHANNELS: readonly AnyRpcChannel[] = [
  busAgentSessionChannels,
  busTriggerChannel,
  busFsWatchChannel,
];

type AppRpcConfig = ConnectionGroupConfig &
  SettingsGlobalGroupConfig &
  SkillsMarketplaceGroupConfig &
  MarketplaceGroupConfig &
  BrowserProjectsGroupConfig &
  Partial<SyncAppGroupConfig>;

type ProjectRpcConfig = SkillsMarketplaceInstallGroupConfig &
  Partial<SyncProjectGroupConfig> &
  Partial<SyncBusChannelConfig>;

function toCoreLogger(logger: RpcLogger): Logger {
  const forward =
    (write: (obj: unknown, msg?: string) => void) =>
    (obj: unknown, msg?: unknown): void => {
      if (typeof msg === "string") write(obj, msg);
      else write(obj);
    };
  const coreLogger: Logger = {
    level: "info",
    info: forward(logger.info.bind(logger)),
    warn: forward(logger.warn.bind(logger)),
    error: forward(logger.error.bind(logger)),
    debug: forward(logger.debug.bind(logger)),
    trace: () => undefined,
    fatal: forward(logger.error.bind(logger)),
    child: () => coreLogger,
  };
  return coreLogger;
}

export class BrowserRpcApp {
  readonly registry: BrowserProjectRegistry<ProjectRpcConfig>;
  readonly hub: ChatSessionHub;
  readonly appRpc: RpcRegistry;
  readonly projectMethods: ProjectMethodIndex;
  private readonly host: AgentHost;
  private readonly dispatcher: RpcDispatcher;
  private readonly bus: RpcBusSource;
  private readonly logger: RpcLogger;
  private readonly syncManager: BrowserSyncManager | null;
  private readonly handlers = new Set<RpcConnectionHandler>();
  private disposePromise: Promise<void> | null = null;
  private disposed = false;

  private constructor(options: {
    host: AgentHost;
    registry: BrowserProjectRegistry<ProjectRpcConfig>;
    hub: ChatSessionHub;
    appRpc: RpcRegistry;
    projectMethods: ProjectMethodIndex;
    logger: RpcLogger;
    syncManager: BrowserSyncManager | null;
  }) {
    const { registry } = options;
    this.host = options.host;
    this.registry = registry;
    this.hub = options.hub;
    this.appRpc = options.appRpc;
    this.projectMethods = options.projectMethods;
    this.logger = options.logger;
    this.syncManager = options.syncManager;
    this.dispatcher = new RpcDispatcher({
      appMethods: this.appRpc.methods,
      projectMethods: this.projectMethods,
      resolveProject: (projectId) => registry.get(projectId)?.rpc,
      logger: this.logger,
    });
    this.bus = createRpcBusSource({
      appChannels: this.appRpc.channels,
      resolveProject: (projectId) => registry.get(projectId)?.rpc,
    });
  }

  static async create(options: BrowserRpcAppOptions = {}): Promise<BrowserRpcApp> {
    const logger = options.logger ?? consoleRpcLogger;
    const coreLogger = toCoreLogger(logger);
    const host = await createAgentHost({
      logger: coreLogger,
      getLocale: () => (typeof navigator !== "undefined" ? navigator.language : "en"),
    });
    let syncManager: BrowserSyncManager | null = null;
    try {
      const modelSettings = createModelSettingsStore({
        initial: await readOpfsJson<unknown>(MODEL_SETTINGS_FILE, undefined),
        save: (next) => writeOpfsJson(MODEL_SETTINGS_FILE, next),
      });
      applyModelSettings(host.models, modelSettings.get());
      const env = import.meta.env as { readonly VITE_CLOUD_API_BASE_URL?: string };
      const rawCloudBase = options.cloudApiBaseUrl ?? env.VITE_CLOUD_API_BASE_URL ?? "";
      const cloudApiBase = rawCloudBase.trim().replace(/\/+$/, "");
      const cloudTokenProvider = cloudApiBase
        ? createCloudTokenProvider({
            apiBaseUrl: cloudApiBase,
            fetchImpl: options.cloudFetchFn,
          })
        : null;
      if (cloudTokenProvider) {
        host.models.configureCloudProvider({
          baseUrl: `${cloudApiBase}/v1/llm`,
          getToken: () => cloudTokenProvider.getToken(),
          onTokenInvalidated: () => cloudTokenProvider.clear(),
          initialAuthStatus: "unknown",
        });
      }
      const hub = new ChatSessionHub(logger);
      const skillMarketplace = createSkillMarketplaceClient({
        fetchFn: options.marketplace?.fetchFn,
        manifestUrl: options.marketplace?.skillManifestUrl,
      });
      const projectMarketplace = createProjectMarketplaceClient({
        fetchFn: options.marketplace?.fetchFn,
        manifestUrl: options.marketplace?.projectManifestUrl,
      });
      const promptMarketplace = createPromptMarketplaceClient({
        fetchFn: options.marketplace?.fetchFn,
        baseUrl: options.marketplace?.promptBaseUrl,
      });
      let registry: BrowserProjectRegistry<ProjectRpcConfig>;
      const fanout = createRunConfigFanout({
        listProjects: () => registry.listRecords().map((record) => record.handle),
        logger,
      });

      const cloudSyncClient =
        options.cloudSyncClient ??
        (cloudApiBase
          ? createHttpCloudSyncClient({
              apiBaseUrl: cloudApiBase,
              credentials: "include",
              clientHeader: "browser",
              fetchImpl: options.cloudFetchFn,
            })
          : null);

      syncManager = cloudSyncClient
        ? new BrowserSyncManager({
            cloudClient: cloudSyncClient,
            logger,
            getProjectRecord: (projectId) => registry.get(projectId),
            createFromCloudSpace: (baseName, preHydrate) =>
              registry.createFromCloudSpace(baseName, preHydrate),
            createStateStore: options.createSyncStateStore,
            debounceMs: options.syncDebounceMs,
            pollIntervalMs: options.syncPollIntervalMs,
            foregroundResumeCooldownMs: options.syncForegroundResumeCooldownMs,
            now: options.syncNow,
          })
        : null;

      const appGroups: readonly AnyRpcGroup[] = syncManager
        ? [...APP_GROUPS, syncAppGroup]
        : APP_GROUPS;
      const projectGroups: readonly AnyRpcGroup[] = syncManager
        ? [...PROJECT_GROUPS, syncProjectGroup]
        : PROJECT_GROUPS;
      const projectChannels: readonly AnyRpcChannel[] = syncManager
        ? [...PROJECT_CHANNELS, busSyncChannel]
        : PROJECT_CHANNELS;

      const activeSyncManager = syncManager;
      registry = new BrowserProjectRegistry<ProjectRpcConfig>(coreLogger, host, {
        chatHub: hub,
        fanout,
        groups: projectGroups,
        channels: projectChannels,
        config: {
          skillsMarketplace: skillMarketplace,
          ...(activeSyncManager
            ? {
                sync: activeSyncManager.asProjectPort(),
                syncBus: activeSyncManager.asBusSource(),
              }
            : {}),
        },
        logger,
        ...(activeSyncManager
          ? {
              onProjectOpened: async (record) => {
                await activeSyncManager.attachProject(record);
              },
              onProjectBeforeDelete: async (dirName) => {
                await activeSyncManager.drainDir(dirName);
              },
            }
          : {}),
        onProjectDeleted: (dirName) => deleteOpfsSyncState(dirName),
      });
      fanout.onRunConfigChange(modelSettings.get().text);
      const projectMethods = projectMethodIndex(projectGroups);
      const appRpc = await attachAppRpc<AppRpcConfig>(host.ctx, {
        groups: appGroups,
        config: {
          authRequired: false,
          appVersion: options.appVersion ?? null,
          listProjects: () => registry.listInfo(),
          listProjectMethods: () =>
            registry.listRecords().map((record) => ({ projectId: record.projectId, methods: [...record.rpc.methods.keys()] })),
          modelSettings: createModelSettingsPort({
            store: modelSettings,
            models: host.models,
            onRunConfigChange: fanout.onRunConfigChange,
            onCloudAuthChange: (authenticated) => {
              if (!authenticated) cloudTokenProvider?.clear();
              syncManager?.setAuthenticated(authenticated);
            },
            logger,
          }),
          createProject: (name, options) => registry.create(name, options),
          importProject: (zipBytes, options) => registry.importFromZip(zipBytes, options),
          removeProject: (projectId) => registry.remove(projectId),
          deleteProject: (projectId) => registry.delete(projectId),
          listMarketplace: () => skillMarketplace.getManifest(),
          projectMarketplace,
          promptMarketplace,
          installProject: ({ zipBytes }) => registry.installFromZip(zipBytes),
          ...(syncManager ? { syncApp: syncManager.asAppPort() } : {}),
        },
      });
      assertDisjointMethodNames(appRpc.methods, projectMethods);
      await registry.load();
      return new BrowserRpcApp({
        host,
        registry,
        hub,
        appRpc,
        projectMethods,
        logger,
        syncManager,
      });
    } catch (err) {
      await syncManager?.dispose().catch(() => {});
      await host.dispose();
      throw err;
    }
  }

  readPreviewResource(
    projectId: string,
    rawRelPath: string,
    options?: ReadOpfsPreviewOptions,
  ): Promise<OpfsPreviewResponse> {
    const resolveVirtualRoot = async (): Promise<string> => {
      const record = this.registry.get(projectId);
      return record
        ? record.handle.project.rootPath
        : `/${storageScope()}projects/unknown-${projectId}`;
    };
    return servePreviewResource(
      resolveVirtualRoot,
      rawRelPath,
      async (canonicalPath, select) => {
        const record = this.registry.get(projectId);
        if (!record) return null;
        return record.fsPort.readFileSlice(canonicalPath, select);
      },
      options,
    );
  }

  async exportProjectZip(
    projectId: string,
    options?: { readonly mode?: ProjectExportMode },
  ): Promise<{ readonly filename: string; readonly body: ArrayBuffer }> {
    const record = this.registry.get(projectId);
    if (!record) {
      throw new NotFoundError(`Project not found: ${projectId}`);
    }
    const { filename, bytes } = await exportProjectZipBytes(
      record.fsPort,
      record.handle.project.getName(),
      options,
    );
    return {
      filename,
      body: toStandaloneArrayBuffer(bytes),
    };
  }

  private postBinResponse(
    port: RpcMessagePort,
    payload: WorkerBinFromWorker,
    body?: ArrayBuffer,
  ): void {
    try {
      if (body && body.byteLength > 0) {
        port.postMessage(payload, [body]);
      } else {
        port.postMessage(payload);
      }
    } catch {
      void 0;
    }
  }

  private async handleBinRequest(port: RpcMessagePort, req: WorkerBinToWorker): Promise<void> {
    if (this.disposed) {
      this.postBinResponse(port, {
        ch: "bin",
        id: req.id,
        ok: false,
        error: { message: "browser rpc app disposed" },
      });
      return;
    }
    try {
      if (req.op === "preview") {
        const preview = await this.readPreviewResource(req.projectId, req.relPath ?? "", req.options);
        const body = preview.body;
        this.postBinResponse(
          port,
          {
            ch: "bin",
            id: req.id,
            ok: true,
            preview,
          },
          body,
        );
        return;
      }
      if (req.op === "export-zip") {
        const zip = await this.exportProjectZip(
          req.projectId,
          req.mode ? { mode: req.mode } : undefined,
        );
        this.postBinResponse(
          port,
          {
            ch: "bin",
            id: req.id,
            ok: true,
            zip,
          },
          zip.body,
        );
        return;
      }
      this.postBinResponse(port, {
        ch: "bin",
        id: (req as { id: number }).id,
        ok: false,
        error: { message: `Unsupported binary op: ${String((req as { op?: unknown }).op)}` },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const name = err instanceof Error && err.name && err.name !== "Error" ? err.name : undefined;
      this.postBinResponse(port, {
        ch: "bin",
        id: req.id,
        ok: false,
        error: { message, ...(name ? { name } : {}) },
      });
    }
  }

  attachPort(port: RpcMessagePort): void {
    if (this.disposed) return;
    const handler = new RpcConnectionHandler(
      { send: (data) => port.postMessage({ ch: "rpc", frame: data }) },
      this.dispatcher,
      {
        hub: this.hub,
        resolveProject: (projectId) => this.registry.get(projectId),
        bus: this.bus,
        logger: this.logger,
      },
    );
    this.handlers.add(handler);
    port.onmessage = (ev: MessageEvent) => {
      if (!isWorkerEnvelopeToWorker(ev.data)) return;
      if (ev.data.ch === "bin") {
        if (typeof ev.data.id === "number") {
          void this.handleBinRequest(port, ev.data);
        }
        return;
      }
      if (this.disposed) return;
      if (
        ev.data.ch === "rpc" &&
        (typeof ev.data.frame === "string" || (typeof ev.data.frame === "object" && ev.data.frame !== null))
      ) {
        handler.onMessage(ev.data.frame);
      }
    };
    port.onmessageerror = () => {
      this.logger.debug({}, "rpc frame could not be deserialized");
    };
    port.postMessage({ ch: "ctrl", kind: "ready" });
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise;
    this.disposed = true;
    this.disposePromise = (async () => {
      for (const handler of this.handlers) {
        try {
          handler.onClose();
        } catch {
          void 0;
        }
      }
      this.handlers.clear();
      await this.syncManager?.dispose();
      await this.registry.closeAll();
      await flushOpfsJsonWrites();
      await this.host.dispose();
    })();
    return this.disposePromise;
  }
}

export interface RpcMessagePort {
  postMessage(data: unknown, transfer?: Transferable[]): void;
  onmessage: ((ev: MessageEvent) => unknown) | null;
  onmessageerror: ((ev: MessageEvent) => unknown) | null;
}
