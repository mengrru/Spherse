import { RpcErrorCode } from "@spherse/contracts";
import { RpcAppError } from "@spherse/rpc/host";
import type { ProjectMethodIndex, RpcHandlerEntry, TieredRpcDispatcherOptions } from "@spherse/rpc/registry";
import type { ProjectRecord, ProjectRegistry } from "../registry.js";

export type RpcDispatchInputs = Pick<
  TieredRpcDispatcherOptions,
  "appMethods" | "projectMethods" | "resolveProject"
>;

export function requireProjectRecord(
  registry: Pick<ProjectRegistry, "get">,
  projectId: string,
): ProjectRecord {
  const record = registry.get(projectId);
  if (!record) throw new RpcAppError(RpcErrorCode.AppNotFound, "Unknown project");
  return record;
}

export function createDispatchInputs(
  registry: Pick<ProjectRegistry, "get">,
  appMethods: ReadonlyMap<string, RpcHandlerEntry>,
  projectMethods: ProjectMethodIndex,
): RpcDispatchInputs {
  return {
    appMethods,
    projectMethods,
    resolveProject: (projectId) => requireProjectRecord(registry, projectId).rpc,
  };
}
