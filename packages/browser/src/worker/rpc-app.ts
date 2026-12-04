import type { Logger } from "@spherse/core";
import { createAgentHost } from "@spherse/core/host";
import { RpcErrorCode } from "@spherse/contracts";
import {
  RpcAppError,
  RpcConnectionHandler,
  RpcDispatcher,
  type RpcContext,
  type RpcLogger,
  type RpcMethodEntry,
  type RpcRegistry,
} from "@spherse/rpc/host";
import { ChatSessionHub } from "@spherse/rpc/chat";
import { BrowserProjectRegistry } from "./registry.js";
import {
  BrowserModelSettingsStore,
  applyModelSettings,
  createBrowserModelSettings,
} from "./model-settings.js";
import { createWorkerBusSource } from "./bus.js";
import { buildBrowserMethodRegistry } from "./methods/index.js";
import { createBrowserRegistryMethods } from "./methods/browser.js";
import { consoleRpcLogger } from "./logger.js";

export interface BrowserRpcAppOptions {
  logger?: RpcLogger;
  appVersion?: string | null;
}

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
  readonly registry: BrowserProjectRegistry;
  readonly hub: ChatSessionHub;
  private readonly ctx: RpcContext;
  private readonly methods: Map<string, RpcMethodEntry>;
  private readonly logger: RpcLogger;

  private constructor(options: {
    registry: BrowserProjectRegistry;
    ctx: RpcContext;
    methods: Map<string, RpcMethodEntry>;
    logger: RpcLogger;
    hub: ChatSessionHub;
  }) {
    this.registry = options.registry;
    this.ctx = options.ctx;
    this.methods = options.methods;
    this.logger = options.logger;
    this.hub = options.hub;
  }

  static async create(options: BrowserRpcAppOptions = {}): Promise<BrowserRpcApp> {
    const logger = options.logger ?? consoleRpcLogger;
    const coreLogger = toCoreLogger(logger);
    const host = await createAgentHost({ logger: coreLogger });
    try {
      const modelSettingsStore = await BrowserModelSettingsStore.open();
      const storedSettings = modelSettingsStore.get();
      applyModelSettings(host.models, storedSettings);
      const registry = await BrowserProjectRegistry.open(coreLogger, host);
      if (storedSettings.text.defaultModel) {
        registry.setDefaultModel(storedSettings.text.defaultModel);
      }
      registry.setSampling(storedSettings.text.sampling);
      registry.setThinkingLevel(storedSettings.text.thinkingLevel);
      const hub = new ChatSessionHub(logger);
      const registryPort: RpcRegistry = {
        getSupportedProviders: () => host.models.getSupportedProviders(),
        getImageSupportedProviders: () => host.models.getImageSupportedProviders(),
        listInfo: () => registry.listInfo(),
        getInfo: (projectId) => registry.getInfo(projectId),
      };
      const ctx: RpcContext = {
        resolveProject(projectId: string) {
          const project = registry.get(projectId);
          if (!project) throw new RpcAppError(RpcErrorCode.AppNotFound, "Unknown project");
          return project;
        },
        registry: registryPort,
        modelSettings: createBrowserModelSettings(modelSettingsStore, host.models, registry, logger),
        authRequired: false,
        appVersion: options.appVersion ?? null,
        hub,
        bus: createWorkerBusSource(registry),
      };
      const methods = buildBrowserMethodRegistry(createBrowserRegistryMethods(registry));
      return new BrowserRpcApp({ registry, ctx, methods, logger, hub });
    } catch (err) {
      await host.dispose();
      throw err;
    }
  }

  attachPort(port: MessagePort): void {
    const dispatcher = new RpcDispatcher({
      methods: this.wrapWithStoreBarrier(this.methods),
      ctx: this.ctx,
      logger: this.logger,
    });
    const handler = new RpcConnectionHandler(
      { send: (data) => port.postMessage(data) },
      dispatcher,
      this.hub,
      this.ctx,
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

  private wrapWithStoreBarrier(methods: Map<string, RpcMethodEntry>): Map<string, RpcMethodEntry> {
    const wrapped = new Map<string, RpcMethodEntry>();
    for (const [name, entry] of methods) {
      wrapped.set(name, {
        params: entry.params,
        handler: (params, ctx, conn) =>
          this.registry.storesReady().then(() => entry.handler(params, ctx, conn)),
      });
    }
    return wrapped;
  }
}
