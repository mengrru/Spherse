import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import type { AddressInfo } from "node:net";
import websocket from "@fastify/websocket";
import multipart from "@fastify/multipart";
import { createAgentHost, HostServiceKey } from "@spherse/core/host";
import type { HostContext } from "@spherse/core/host";
import type { Logger } from "@spherse/core";
import {
  NotFoundError,
  ValidationError,
  AccessDeniedError,
  ConflictError,
} from "@spherse/core";
import { ProjectRegistry } from "./registry.js";
import { createServerLogger, createPrettyStream } from "./logger.js";
import { HttpError, errorMessage } from "./errors.js";
import { registerAuthHook, type AuthOptions } from "./middlewares/auth.js";
import { registerAuthGatedCors } from "./middlewares/cors.js";
import { registerHostGuard } from "./middlewares/host-guard.js";
import { registerAllRoutes } from "./routes/index.js";
import { setAppVersion } from "./server-info.js";
import { ChatSessionHub } from "./chat/index.js";
import { handleChatWebSocket } from "./chat/index.js";
import { handleBusWebSocket } from "./bus/index.js";
import { handleRpcWebSocket } from "./rpc/index.js";
import { ModelSettingsStore, applyModelSettings } from "./model-settings.js";
import {
  closeMultiProjectServer,
  type ServerCloseOptions,
} from "./shutdown.js";

export { ProjectRegistry, type ProjectContext, type ProjectContextCompat, type ProjectInfo, type RegisterOptions } from "./registry.js";
export type { ServerCloseOptions } from "./shutdown.js";
export { ModelSettingsStore } from "./model-settings.js";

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
          const url = req.url ?? "";
          const stripped = url.includes("?") ? `${url.split("?", 1)[0]}?<redacted>` : url;
          return {
            method: req.method,
            url: stripped,
            remotePort: req.socket?.remotePort,
          };
        },
      },
    },
    forceCloseConnections: true,
  });

  const hostGuard = registerHostGuard(fastify);
  registerAuthGatedCors(fastify, () => options?.auth?.accessToken);

  await fastify.register(websocket);
  await fastify.register(multipart, {
    limits: { fileSize: 5 * 1024 * 1024 },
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

  const chatHub = new ChatSessionHub(logger);
  const agentHost = await createAgentHost({ logger });
  const appHost: HostContext = agentHost.ctx;
  appHost.provide(HostServiceKey.hub, chatHub);

  const modelSettingsStore = new ModelSettingsStore({ filePath: options?.modelSettingsPath });
  const modelSettings = modelSettingsStore.get();
  applyModelSettings(agentHost.models, modelSettings);

  const registry = new ProjectRegistry(logger, {
    host: appHost,
    models: agentHost.models,
    defaultModel: modelSettings.text.defaultModel,
    sampling: modelSettings.text.sampling,
    thinkingLevel: modelSettings.text.thinkingLevel,
    onRuntimeRemoved: (runtime) => chatHub.closeRuntime(runtime),
  });

  registerAuthHook(fastify, options?.auth ?? {});
  registerAllRoutes(fastify, registry, {
    authRequired: Boolean(options?.auth?.accessToken),
  });
  handleChatWebSocket(fastify, registry, chatHub);
  handleBusWebSocket(fastify, registry);
  handleRpcWebSocket(fastify, registry, chatHub, appHost, {
    modelSettingsStore,
    models: agentHost.models,
    authRequired: Boolean(options?.auth?.accessToken),
  });

  fastify.addHook("onResponse", async (req, reply) => {
    const urlPath = req.url.split("?", 1)[0];
    if (!urlPath.includes("/preview/")) return;
    req.log.info({ statusCode: reply.statusCode, url: urlPath.replace(/(\/__auth\/)[^/]+/g, "$1<redacted>") }, "preview response");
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
  try {
    await listen();
  } catch (err) {
    await agentHost.dispose();
    throw err;
  }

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
        { hub: chatHub, registry, fastify, logger, host: agentHost },
        closeOptions,
      );
      return closePromise;
    },
  };
}