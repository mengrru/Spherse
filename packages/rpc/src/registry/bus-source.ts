import { GLOBAL_BUS_PROJECT_ID, RpcErrorCode } from "@spherse/contracts";
import { RpcAppError } from "../host/index.js";
import type { RpcBusSource } from "../host/ports.js";
import type { ChannelProvider, RpcRegistry } from "./registry.js";

export interface RpcBusSourceOptions {
  appChannels: ReadonlyMap<string, ChannelProvider>;
  resolveProject(projectId: string): Pick<RpcRegistry, "channels"> | undefined;
}

export function createRpcBusSource(options: RpcBusSourceOptions): RpcBusSource {
  return {
    attach(projectId, channel, emit) {
      const channels =
        projectId === GLOBAL_BUS_PROJECT_ID ? options.appChannels : projectChannels(options.resolveProject, projectId);
      const provider = channels.get(channel);
      if (!provider) {
        throw new RpcAppError(RpcErrorCode.ScopeNotSupported, `Unsupported bus channel: ${channel}`);
      }
      return { detach: provider.attach(emit) };
    },
  };
}

function projectChannels(
  resolveProject: RpcBusSourceOptions["resolveProject"],
  projectId: string,
): ReadonlyMap<string, ChannelProvider> {
  const project = resolveProject(projectId);
  if (!project) {
    throw new RpcAppError(RpcErrorCode.AppNotFound, `Unknown project: ${projectId}`);
  }
  return project.channels;
}
