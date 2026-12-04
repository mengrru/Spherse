import type { FastifyInstance } from "fastify";
import {
  RpcConnectionHandler,
  RpcDispatcher,
  type RpcLogger,
  type RpcSocket,
} from "@spherse/rpc/host";
import {
  createRpcBusSource,
  type ProjectMethodIndex,
  type RpcBusSource,
  type RpcRegistry,
} from "@spherse/rpc/registry";
import type { ChatSessionHub } from "@spherse/rpc/chat";
import type { ProjectRecord, ProjectRegistry } from "../registry.js";
import { registerRpcDebugGateway } from "./debug-gateway.js";
import { createDispatchInputs, type RpcDispatchInputs } from "./dispatch-inputs.js";

export interface RpcServerOptions {
  registry: ProjectRegistry;
  appRpc: Pick<RpcRegistry, "methods" | "channels">;
  projectMethods: ProjectMethodIndex;
  hub: ChatSessionHub;
  rpcDebug: boolean;
}

export interface RpcCore {
  readonly dispatch: RpcDispatchInputs;
  readonly bus: RpcBusSource;
  readonly resolveProject: (projectId: string) => ProjectRecord | undefined;
  readonly hub: ChatSessionHub;
}

export function createRpcCore(
  registry: Pick<ProjectRegistry, "get">,
  appRpc: Pick<RpcRegistry, "methods" | "channels">,
  projectMethods: ProjectMethodIndex,
  hub: ChatSessionHub,
): RpcCore {
  const resolveProject = (projectId: string): ProjectRecord | undefined => registry.get(projectId);
  return {
    dispatch: createDispatchInputs(registry, appRpc.methods, projectMethods),
    bus: createRpcBusSource({
      appChannels: appRpc.channels,
      resolveProject: (projectId) => resolveProject(projectId)?.rpc,
    }),
    resolveProject,
    hub,
  };
}

export function createRpcConnection(
  socket: RpcSocket,
  core: RpcCore,
  logger: RpcLogger,
): RpcConnectionHandler {
  const dispatcher = new RpcDispatcher({ ...core.dispatch, logger });
  return new RpcConnectionHandler(socket, dispatcher, {
    hub: core.hub,
    resolveProject: core.resolveProject,
    bus: core.bus,
    logger,
  });
}

export function handleRpcWebSocket(fastify: FastifyInstance, options: RpcServerOptions): void {
  const core = createRpcCore(options.registry, options.appRpc, options.projectMethods, options.hub);
  if (options.rpcDebug) {
    registerRpcDebugGateway(fastify, core.dispatch, fastify.log);
  }
  fastify.get("/ws/rpc", { websocket: true }, (socket) => {
    const handler = createRpcConnection(socket, core, fastify.log);
    socket.on("message", (raw: Buffer) => handler.onMessage(raw));
    socket.on("close", () => handler.onClose());
    socket.on("error", () => handler.onClose());
  });
}
