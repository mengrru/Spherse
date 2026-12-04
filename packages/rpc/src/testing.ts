import type { Component } from "@spherse/core";
import { assertActive, createAgentHost, type AgentHost } from "@spherse/core";
import type {
  AnyRpcChannel,
  AnyRpcGroup,
  ChatStarter,
  RpcHandlerEntry,
} from "./registry/index.js";
import { createRpcRegistry, type ChannelProvider } from "./registry/registry.js";

export interface MountGroupOptions {
  services?: Record<string, unknown>;
  config?: Record<string, unknown>;
}

export interface MountedGroup {
  methods: Map<string, RpcHandlerEntry>;
  channels: Map<string, ChannelProvider>;
  host: AgentHost;
  dispose(): Promise<void>;
}

export async function mountGroup(
  group: AnyRpcGroup | AnyRpcChannel,
  options: MountGroupOptions = {},
): Promise<MountedGroup> {
  const host = await createAgentHost();
  try {
    for (const [name, value] of Object.entries(options.services ?? {})) {
      host.ctx.provide(name, value);
    }
    const rpc = createRpcRegistry();
    const chat: ChatStarter = { startDetachedRun: async () => {} };
    const fiber = host.ctx.use(group as Component.Object<object>, { rpc, chat, ...options.config });
    await fiber;
    if (!group.optional) assertActive(fiber);
    return { methods: rpc.methods, channels: rpc.channels, host, dispose: () => host.dispose() };
  } catch (err) {
    await host.dispose();
    throw err;
  }
}
