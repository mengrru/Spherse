import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import type { AddressInfo } from "node:net";
import websocket from "@fastify/websocket";
import multipart from "@fastify/multipart";
import {
  createAgentHost,
  NotFoundError,
  ValidationError,
  AccessDeniedError,
  ConflictError,
  type AgentHost,
  type Logger,
} from "@spherse/core";
import {
  applyModelSettings,
  createModelSettingsPort,
  createRunConfigFanout,
} from "@spherse/rpc/model-settings";
import { ChatSessionHub } from "@spherse/rpc/chat";
import { assertDisjointMethodNames, attachAppRpc, projectMethodIndex } from "@spherse/rpc/registry";
import { MAX_ATTACHMENT_BYTES } from "@spherse/contracts";
import { ProjectRegistry, type ProjectInfo } from "./registry.js";
import { PreviewTicketManager, redactPreviewUrl } from "./preview-tickets.js";
import { createNodeModelSettingsStore } from "./model-settings.js";
import { createServerLogger, createPrettyStream } from "./logger.js";
import { HttpError, errorMessage } from "./errors.js";
import { registerAuthHook, type AuthOptions } from "./middlewares/auth.js";
import { registerAuthGatedCors } from "./middlewares/cors.js";
import { registerHostGuard } from "./middlewares/host-guard.js";
import { registerAllRoutes } from "./routes/index.js";
import { getAppVersion, setAppVersion } from "./server-info.js";
import { handleRpcWebSocket } from "./rpc/index.js";
import {
  appRpcChannels,
  appRpcGroups,
  projectRpcChannels,
  projectRpcGroups,
  projectRpcConfig,
  type AppRpcConfig,
} from "./rpc/groups.js";
import {
  installServerMarketplaceProject,
  marketplaceService,
  projectMarketplaceService,
  validateServerProjectInstallParams,
} from "./marketplace.js";
import { promptMarketplaceService } from "./prompt-marketplace.js";
import {
  closeMultiProjectServer,
  rollbackServerStartup,
  type ServerCloseOptions,
} from "./shutdown.js";

export { ProjectRegistry } from "./registry.js";
export type { ProjectInfo } from "./registry.js";
export type { ServerCloseOptions } from "./shutdown.js";
export { createNodeModelSettingsStore } from "./model-settings.js";
export { serverCloseBudgetMs } from "./shutdown.js";

export const DEFAULT_SERVER_PORT = 53972;

export interface MultiProjectServer {
  fastify: FastifyInstance;
  registry: ProjectRegistry;
  logger: Logger;
  addAllowedHosts: (hosts: string[]) => void;
  removeAllowedHosts: (hosts: string[]) => void;
  close: (options?: ServerCloseOptions) => Promise<void>;
}

export interface CreateServerOptions {
  auth?: AuthOptions;
  port?: number;
  appVersion?: string;
  modelSettingsPath?: string;
  rpcDebug?: boolean;
  getLocale?: () => string;
  onProjectUpdated?: (info: ProjectInfo) => void | Promise<void>;
}

export async function createMultiProjectServer(
  options?: CreateServerOptions,
): Promise<MultiProjectServer> {
  const prettyStream = createPrettyStream();
  const logger = createServerLogger(prettyStream);
  setAppVersion(options?.appVersion);

  const fastify = Fastify({
    logger: {
      level: "debug",
      stream: prettyStream,
      serializers: {
        req(req: FastifyRequest) {
          return {
            method: req.method,
            url: redactPreviewUrl(req.url ?? ""),
            remotePort: req.socket?.remotePort,
          };
        },
      },
    },
    forceCloseConnections: true,
  });
  const chatHub = new ChatSessionHub(logger);
  const previewTickets = new PreviewTicketManager();
  let agentHost: AgentHost | undefined;

  try {
    const hostGuard = registerHostGuard(fastify);
    registerAuthGatedCors(fastify, () => options?.auth?.accessToken, previewTickets);

    await fastify.register(websocket);
    await fastify.register(multipart, {
      limits: { fileSize: MAX_ATTACHMENT_BYTES },
    });

    fastify.get("/health", { schema: { response: { 200: { type: "object", properties: { ok: { type: "boolean" } } } } } }, async () => ({ ok: true }));

    fastify.setErrorHandler((err, req, reply) => {
      if (err instanceof HttpError) {
        return reply.code(err.statusCode).send(err.body ?? { error: err.message });
      }
      if (err instanceof NotFoundError) {
        return reply.code(404).send({ error: err.message });
      }
      if (err instanceof ValidationError) {
        return reply.code(400).send({ error: err.message });
      }
      if (err instanceof AccessDeniedError) {
        return reply.code(403).send({ error: err.message });
      }
      if (err instanceof ConflictError) {
        return reply.code(409).send({ error: err.message });
      }
      if (err instanceof Error && "validation" in err && err.validation) {
        return reply.code(400).send({ error: err.message });
      }
      req.log.error({ err }, "unhandled request error");
      reply.code(500).send({ error: errorMessage(err) });
    });

    fastify.setNotFoundHandler((req, reply) => {
      reply.code(404).send({ error: "Route not found" });
    });

    const host = await createAgentHost({ logger, getLocale: options?.getLocale });
    agentHost = host;

    const modelSettingsStore = createNodeModelSettingsStore({
      filePath: options?.modelSettingsPath,
      logger,
    });
    applyModelSettings(host.models, modelSettingsStore.get());

    let registry: ProjectRegistry;
    const fanout = createRunConfigFanout({
      listProjects: () => registry.records().map((record) => record.handle),
      logger,
    });
    registry = new ProjectRegistry(logger, {
      host: host.ctx,
      chatHub: chatHub,
      fanout,
      groups: projectRpcGroups,
      channels: projectRpcChannels,
      config: projectRpcConfig,
      onProjectRemoved: (projectId) => previewTickets.revokeProject(projectId),
      onProjectUpdated: options?.onProjectUpdated,
    });
    fanout.onRunConfigChange(modelSettingsStore.get().text);
    const modelSettings = createModelSettingsPort({
      store: modelSettingsStore,
      models: host.models,
      onRunConfigChange: fanout.onRunConfigChange,
      logger,
    });

    const appRpcConfig: AppRpcConfig = {
      authRequired: Boolean(options?.auth?.accessToken),
      appVersion: getAppVersion() ?? null,
      listProjects: () => registry.listInfo(),
      listProjectMethods: () =>
        registry.records().map((record) => ({ projectId: record.projectId, methods: [...record.rpc.methods.keys()] })),
      modelSettings,
      listMarketplace: () => marketplaceService.getManifest(),
      projectMarketplace: projectMarketplaceService,
      promptMarketplace: promptMarketplaceService,
      validateInstallProjectParams: validateServerProjectInstallParams,
      installProject: installServerMarketplaceProject,
    };
    const appRpc = await attachAppRpc(host.ctx, {
      groups: appRpcGroups,
      channels: appRpcChannels,
      config: appRpcConfig,
    });
    assertDisjointMethodNames(appRpc.methods, projectMethodIndex(projectRpcGroups));

    registerAuthHook(fastify, { ...options?.auth, previewTickets });
    registerAllRoutes(fastify, registry, {
      authRequired: Boolean(options?.auth?.accessToken),
      previewTickets,
    });
    handleRpcWebSocket(fastify, {
      registry,
      appRpc,
      projectMethods: projectMethodIndex(projectRpcGroups),
      hub: chatHub,
      rpcDebug: options?.rpcDebug === true,
    });

    fastify.addHook("onResponse", async (req, reply) => {
      const urlPath = req.url.split("?", 1)[0];
      if (!urlPath.includes("/preview/")) return;
      req.log.info({ statusCode: reply.statusCode, url: redactPreviewUrl(urlPath) }, "preview response");
    });

    const preferredPort = options?.port ?? DEFAULT_SERVER_PORT;
    const listen = async (): Promise<void> => {
      try {
        await fastify.listen({ port: preferredPort, host: "127.0.0.1" });
      } catch (err) {
        if ((err as NodeJS.ErrnoException | undefined)?.code !== "EADDRINUSE") throw err;
        logger.warn({ port: preferredPort }, "default port in use, falling back to OS-assigned port");
        await fastify.listen({ port: 0, host: "127.0.0.1" });
      }
    };
    await listen();

    const address = fastify.server.address() as AddressInfo;
    logger.info({ port: address.port }, "server listening");

    let closePromise: Promise<void> | undefined;

    return {
      fastify,
      registry,
      logger,
      addAllowedHosts: hostGuard.addAllowedHosts,
      removeAllowedHosts: hostGuard.removeAllowedHosts,
      close: (closeOptions?: ServerCloseOptions) => {
        closePromise ??= closeMultiProjectServer(
          { hub: chatHub, registry, fastify, logger, host, previewTickets },
          closeOptions,
        );
        return closePromise;
      },
    };
  } catch (err) {
    await rollbackServerStartup({ fastify, chatHub, agentHost, logger });
    throw err;
  }
}
