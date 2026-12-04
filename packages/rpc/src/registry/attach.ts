import { assertActive, type Component, type Context, type OpenProjectHandle, type SessionsService } from "@spherse/core";
import type { RpcLogger } from "../host/index.js";
import { createRpcRegistry, type RpcRegistry } from "./registry.js";
import {
  assertRpcMountable,
  type AnyRpcChannel,
  type AnyRpcGroup,
  type ChatStarter,
  type ProjectGroupConfig,
} from "./define.js";

export interface ProjectChatHub {
  startDetachedRun(runtime: SessionsService, agentId: string, sessionId: string, content: string): Promise<void>;
  closeRuntime(runtime: SessionsService): void;
}

export interface AttachProjectRpcOptions<Extra extends object = object> {
  chatHub: ProjectChatHub;
  groups: ReadonlyArray<AnyRpcGroup>;
  channels?: ReadonlyArray<AnyRpcChannel>;
  config?: Extra;
}

export interface AttachAppRpcOptions<Extra extends object = object> {
  groups: ReadonlyArray<AnyRpcGroup>;
  channels?: ReadonlyArray<AnyRpcChannel>;
  config?: Extra;
}

type RpcMountable = AnyRpcGroup | AnyRpcChannel;

const attachedProjects = new WeakSet<OpenProjectHandle>();

async function mountAll(
  ctx: Context,
  components: ReadonlyArray<RpcMountable>,
  config: object,
  allowPending: boolean,
): Promise<void> {
  for (const component of components) {
    assertRpcMountable(component);
    const fiber = ctx.use(component as Component.Object<object>, config);
    await fiber;
    if (!(allowPending && component.optional)) assertActive(fiber);
  }
}

export async function attachProjectRpc<Extra extends object = object>(
  handle: OpenProjectHandle,
  options: AttachProjectRpcOptions<Extra>,
): Promise<RpcRegistry> {
  if (attachedProjects.has(handle)) {
    throw new Error("attachProjectRpc was already called for this project handle");
  }
  attachedProjects.add(handle);
  const rpc = createRpcRegistry();
  const chat: ChatStarter = {
    startDetachedRun: (agentId, sessionId, content) =>
      options.chatHub.startDetachedRun(handle.sessions, agentId, sessionId, content),
  };
  const config: ProjectGroupConfig = { ...options.config, rpc, chat };
  await mountAll(handle.ctx, [...options.groups, ...(options.channels ?? [])], config, true);
  return rpc;
}

export async function attachAppRpc<Extra extends object = object>(
  hostCtx: Context,
  options: AttachAppRpcOptions<Extra>,
): Promise<RpcRegistry> {
  const rpc = createRpcRegistry();
  await mountAll(hostCtx, [...options.groups, ...(options.channels ?? [])], { ...options.config, rpc }, false);
  return rpc;
}

export async function closeProject(
  handle: OpenProjectHandle,
  chatHub: ProjectChatHub,
  logger?: RpcLogger,
): Promise<void> {
  try {
    chatHub.closeRuntime(handle.sessions);
  } catch (err) {
    logger?.error({ err }, "chat hub closeRuntime failed");
  }
  await handle.fiber.dispose();
}
