import { createAgentHost, type Logger } from "@spherse/core";
import { RpcErrorCode } from "@spherse/contracts";
import {
  RpcAppError,
  RpcConnectionHandler,
  RpcDispatcher,
  type RpcChatHub,
  type RpcContext,
  type RpcLogger,
} from "@spherse/rpc/host";
import { ChatSessionHub } from "@spherse/rpc/chat";
import {
  agentsGroup,
  chatGroup,
  connectionGroup,
  contentGroup,
  dataGroup,
  debugGroup,
  memoryGroup,
  sessionsGroup,
  settingsGlobalGroup,
  settingsProjectGroup,
  skillsGroup,
  skillsMarketplaceGroup,
  triggersGroup,
  type ConnectionGroupConfig,
  type SettingsGlobalGroupConfig,
  type SkillsMarketplaceGroupConfig,
} from "@spherse/rpc/methods";
import { busAgentSessionChannels, busTriggerChannel } from "@spherse/rpc/bus";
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
  TieredRpcDispatcher,
  type AnyRpcChannel,
  type AnyRpcGroup,
  type ProjectMethodIndex,
  type RpcRegistry,
} from "@spherse/rpc/registry";
import { BrowserProjectRegistry } from "./registry.js";
import { listMarketplace } from "./marketplace.js";
import { attachmentsGroup, browserProjectsGroup, type BrowserProjectsGroupConfig } from "./methods/index.js";
import { readOpfsJson, storageScope, writeOpfsJson } from "./opfs-json.js";
import { consoleRpcLogger } from "./logger.js";

export interface BrowserRpcAppOptions {
  logger?: RpcLogger;
  appVersion?: string | null;
}

const MODEL_SETTINGS_FILE = `${storageScope()}spherse-model-settings.json`;

const APP_GROUPS: readonly AnyRpcGroup[] = [
  connectionGroup,
  chatGroup,
  settingsGlobalGroup,
  skillsMarketplaceGroup,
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
  attachmentsGroup,
];

const PROJECT_CHANNELS: readonly AnyRpcChannel[] = [busAgentSessionChannels, busTriggerChannel];

type AppRpcConfig = ConnectionGroupConfig &
  SettingsGlobalGroupConfig &
  SkillsMarketplaceGroupConfig &
  BrowserProjectsGroupConfig;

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

function createConnectionContext(
  registry: BrowserProjectRegistry,
  hub: RpcChatHub,
  appRpc: RpcRegistry,
): RpcContext {
  const projectOf = (projectId: string) => {
    const record = registry.get(projectId);
    if (!record) throw new RpcAppError(RpcErrorCode.AppNotFound, "Unknown project");
    return record;
  };
  return {
    resolveProject: (projectId: string) => ({ sessionRuntime: projectOf(projectId).handle.sessions }),
    hub,
    bus: createRpcBusSource({
      appChannels: appRpc.channels,
      resolveProject: (projectId: string) => registry.get(projectId)?.rpc,
    }),
  } as RpcContext;
}

function toLegacyDispatcher(tiered: TieredRpcDispatcher, ctx: RpcContext, logger: RpcLogger): RpcDispatcher {
  const dispatcher = new RpcDispatcher({ methods: new Map(), ctx, logger });
  dispatcher.dispatchCall = (frame, send, conn) => tiered.dispatchCall(frame, send, conn);
  return dispatcher;
}

export class BrowserRpcApp {
  readonly registry: BrowserProjectRegistry;
  readonly hub: ChatSessionHub;
  readonly appRpc: RpcRegistry;
  readonly projectMethods: ProjectMethodIndex;
  private readonly dispatcher: TieredRpcDispatcher;
  private readonly connectionCtx: RpcContext;
  private readonly logger: RpcLogger;

  private constructor(options: {
    registry: BrowserProjectRegistry;
    hub: ChatSessionHub;
    appRpc: RpcRegistry;
    projectMethods: ProjectMethodIndex;
    connectionCtx: RpcContext;
    logger: RpcLogger;
  }) {
    const { registry } = options;
    this.registry = registry;
    this.hub = options.hub;
    this.appRpc = options.appRpc;
    this.projectMethods = options.projectMethods;
    this.connectionCtx = options.connectionCtx;
    this.logger = options.logger;
    this.dispatcher = new TieredRpcDispatcher({
      appMethods: this.appRpc.methods,
      projectMethods: this.projectMethods,
      resolveProject: (projectId) => registry.get(projectId)?.rpc,
      beforeCall: () => registry.storesReady(),
      logger: this.logger,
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
      let registry: BrowserProjectRegistry;
      const fanout = createRunConfigFanout({
        listProjects: () => registry.listRecords().map((record) => record.handle),
        logger,
      });
      registry = new BrowserProjectRegistry(coreLogger, host, {
        chatHub: hub,
        fanout,
        groups: PROJECT_GROUPS,
        channels: PROJECT_CHANNELS,
        logger,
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
          listMarketplace,
        },
      });
      assertDisjointMethodNames(appRpc.methods, projectMethods);
      await registry.load();
      return new BrowserRpcApp({
        registry,
        hub,
        appRpc,
        projectMethods,
        connectionCtx: createConnectionContext(registry, hub, appRpc),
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
      toLegacyDispatcher(this.dispatcher, this.connectionCtx, this.logger),
      this.hub,
      this.connectionCtx,
      this.logger,
    );
    port.postMessage({ type: "spherse-worker-ready" });
    port.onmessage = (ev: MessageEvent) => {
      handler.onMessage(ev.data);
    };
    port.onmessageerror = () => {
      handler.onClose();
    };
  }
}
