import { createAgentHost, type Logger } from "@spherse/core";
import type { RpcCallFrame } from "@spherse/contracts";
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
  triggersGroup,
  type ConnectionGroupConfig,
  type MarketplaceGroupConfig,
  type SettingsGlobalGroupConfig,
  type SkillsMarketplaceGroupConfig,
  type SkillsMarketplaceInstallGroupConfig,
} from "@spherse/rpc/methods";
import { busAgentSessionChannels, busFsWatchChannel, busTriggerChannel } from "@spherse/rpc/bus";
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
import { BrowserProjectRegistry } from "./registry.js";
import {
  attachmentsGroup,
  browserProjectsGroup,
  contentUploadGroup,
  type BrowserProjectsGroupConfig,
} from "./methods/index.js";
import { readOpfsJson, storageScope, writeOpfsJson } from "./opfs-json.js";
import { consoleRpcLogger } from "./logger.js";

export interface BrowserMarketplaceOptions {
  fetchFn?: MarketplaceFetch;
  skillManifestUrl?: string;
  projectManifestUrl?: string;
  promptBaseUrl?: string;
}

export interface BrowserRpcAppOptions {
  logger?: RpcLogger;
  appVersion?: string | null;
  storeLoadTimeoutMs?: number;
  warmupBudgetMs?: number;
  marketplace?: BrowserMarketplaceOptions;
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

const STORE_READING_HOST_METHODS: ReadonlySet<string> = new Set(chatGroup.methodSchemas.keys());

type AppRpcConfig = ConnectionGroupConfig &
  SettingsGlobalGroupConfig &
  SkillsMarketplaceGroupConfig &
  MarketplaceGroupConfig &
  BrowserProjectsGroupConfig;

type ProjectRpcConfig = SkillsMarketplaceInstallGroupConfig;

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

function projectIdOf(frame: RpcCallFrame): string | undefined {
  const projectId = frame.params?.projectId;
  return typeof projectId === "string" ? projectId : undefined;
}

export class BrowserRpcApp {
  readonly registry: BrowserProjectRegistry<ProjectRpcConfig>;
  readonly hub: ChatSessionHub;
  readonly appRpc: RpcRegistry;
  readonly projectMethods: ProjectMethodIndex;
  private readonly dispatcher: RpcDispatcher;
  private readonly bus: RpcBusSource;
  private readonly logger: RpcLogger;

  private constructor(options: {
    registry: BrowserProjectRegistry<ProjectRpcConfig>;
    hub: ChatSessionHub;
    appRpc: RpcRegistry;
    projectMethods: ProjectMethodIndex;
    logger: RpcLogger;
  }) {
    const { registry } = options;
    this.registry = registry;
    this.hub = options.hub;
    this.appRpc = options.appRpc;
    this.projectMethods = options.projectMethods;
    this.logger = options.logger;
    this.dispatcher = new RpcDispatcher({
      appMethods: this.appRpc.methods,
      projectMethods: this.projectMethods,
      resolveProject: (projectId) => registry.get(projectId)?.rpc,
      beforeCall: (frame) => {
        if (!this.projectMethods.has(frame.method) && !STORE_READING_HOST_METHODS.has(frame.method)) {
          return undefined;
        }
        const projectId = projectIdOf(frame);
        return projectId === undefined ? undefined : registry.storesReady(projectId);
      },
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
    const host = await createAgentHost({ logger: coreLogger });
    try {
      const modelSettings = createModelSettingsStore({
        initial: await readOpfsJson<unknown>(MODEL_SETTINGS_FILE, undefined),
        save: (next) => writeOpfsJson(MODEL_SETTINGS_FILE, next),
      });
      applyModelSettings(host.models, modelSettings.get());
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
      registry = new BrowserProjectRegistry<ProjectRpcConfig>(coreLogger, host, {
        chatHub: hub,
        fanout,
        groups: PROJECT_GROUPS,
        channels: PROJECT_CHANNELS,
        config: { skillsMarketplace: skillMarketplace },
        logger,
        storeLoadTimeoutMs: options.storeLoadTimeoutMs,
        warmupBudgetMs: options.warmupBudgetMs,
      });
      fanout.onRunConfigChange(modelSettings.get().text);
      const projectMethods = projectMethodIndex(PROJECT_GROUPS);
      const appRpc = await attachAppRpc<AppRpcConfig>(host.ctx, {
        groups: APP_GROUPS,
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
            logger,
          }),
          createProject: (name) => registry.create(name),
          removeProject: (projectId) => registry.remove(projectId),
          listMarketplace: () => skillMarketplace.getManifest(),
          projectMarketplace,
          promptMarketplace,
          installProject: ({ zipBytes }) => registry.installFromZip(zipBytes),
        },
      });
      assertDisjointMethodNames(appRpc.methods, projectMethods);
      await registry.load();
      return new BrowserRpcApp({
        registry,
        hub,
        appRpc,
        projectMethods,
        logger,
      });
    } catch (err) {
      await host.dispose();
      throw err;
    }
  }

  attachPort(port: MessagePort): void {
    const handler = new RpcConnectionHandler(
      { send: (data) => port.postMessage(data) },
      this.dispatcher,
      {
        hub: this.hub,
        resolveProject: (projectId) => this.registry.get(projectId),
        bus: this.bus,
        logger: this.logger,
      },
    );
    port.postMessage({ type: "spherse-worker-ready" });
    port.onmessage = (ev: MessageEvent) => {
      handler.onMessage(ev.data);
    };
    port.onmessageerror = () => {
      this.logger.debug({}, "rpc frame could not be deserialized");
    };
  }
}
