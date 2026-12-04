import type { FastifyInstance } from "fastify";
import {
  RpcConnectionHandler,
  type RpcContext,
  type RpcDispatcher,
  type RpcLogger,
  type RpcModelSettings,
  type RpcProjectContext,
  type RpcRegistry as LegacyRpcRegistry,
  type RpcSocket,
} from "@spherse/rpc/host";
import {
  createRpcBusSource,
  TieredRpcDispatcher,
  type ProjectMethodIndex,
  type RpcBusSource,
  type RpcRegistry,
} from "@spherse/rpc/registry";
import type { ChatSessionHub } from "@spherse/rpc/chat";
import type { ProjectRegistry } from "../registry.js";
import { registerRpcDebugGateway } from "./debug-gateway.js";
import { createDispatchInputs, requireProjectRecord, type RpcDispatchInputs } from "./dispatch-inputs.js";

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
  readonly registry: Pick<ProjectRegistry, "get">;
  readonly hub: ChatSessionHub;
}

export function createRpcCore(
  registry: Pick<ProjectRegistry, "get">,
  appRpc: Pick<RpcRegistry, "methods" | "channels">,
  projectMethods: ProjectMethodIndex,
  hub: ChatSessionHub,
): RpcCore {
  return {
    dispatch: createDispatchInputs(registry, appRpc.methods, projectMethods),
    bus: createRpcBusSource({
      appChannels: appRpc.channels,
      resolveProject: (projectId) => registry.get(projectId)?.rpc,
    }),
    registry,
    hub,
  };
}

const legacyContextFieldsUnusedByTheConnection = {
  registry: {} as LegacyRpcRegistry,
  modelSettings: undefined as unknown as RpcModelSettings,
  authRequired: false,
  appVersion: null,
};

function toLegacyConnectionContext(core: RpcCore): RpcContext {
  return {
    resolveProject(projectId: string) {
      const record = requireProjectRecord(core.registry, projectId);
      return { sessionRuntime: record.handle.sessions } as RpcProjectContext;
    },
    ...legacyContextFieldsUnusedByTheConnection,
    hub: core.hub,
    bus: core.bus,
  };
}

export function createRpcConnection(
  socket: RpcSocket,
  core: RpcCore,
  logger: RpcLogger,
): RpcConnectionHandler {
  const dispatcher = new TieredRpcDispatcher({ ...core.dispatch, logger });
  return new RpcConnectionHandler(
    socket,
    dispatcher as unknown as RpcDispatcher,
    core.hub,
    toLegacyConnectionContext(core),
    logger,
  );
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
