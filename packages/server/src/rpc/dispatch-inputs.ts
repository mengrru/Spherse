import { RpcErrorCode } from "@spherse/contracts";
import {
  RpcAppError,
  type ProjectMethodIndex,
  type RpcDispatcherOptions,
  type RpcHandlerEntry,
} from "@spherse/rpc/host";
import type { ProjectRecord, ProjectRegistry } from "../registry.js";

export type RpcDispatchInputs = Pick<
  RpcDispatcherOptions,
  "appMethods" | "projectMethods" | "resolveProject"
>;

function requireProjectRecord(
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
