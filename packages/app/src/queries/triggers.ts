import { useQuery } from "@tanstack/react-query";
import type { TriggerCreateRequest, TriggerUpdateRequest } from "@spherse/contracts";
import type { ProjectRpcClient } from "../lib/rpc/typed";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";
import type { ProjectTriggerListResponse, TriggerEntry, TriggerInfo } from "../lib/types";

type ProjectTriggers = ProjectTriggerListResponse["triggers"];

export function selectAgentTriggers(triggers: ProjectTriggers | undefined, agentId: string): TriggerInfo[] {
  if (!triggers) return [];
  return triggers.filter((trigger) => trigger.agentId === agentId);
}

export function selectAgentHasEnabledTrigger(
  triggers: ProjectTriggers | undefined,
  agentId: string,
): boolean {
  if (!triggers) return false;
  return triggers.some((trigger) => trigger.agentId === agentId && trigger.enabled);
}

export function projectTriggersQueryOptions(projectId: string, rpc: ProjectRpcClient) {
  return {
    queryKey: projectQueryKeys.triggers(projectId),
    queryFn: () => rpc.call("triggers.listProject"),
    gcTime: Number.POSITIVE_INFINITY,
  };
}

export function useProjectTriggers(projectId: string, rpc: ProjectRpcClient) {
  return useQuery(projectTriggersQueryOptions(projectId, rpc));
}

export function useAgentTriggers(projectId: string, rpc: ProjectRpcClient, agentId: string) {
  const query = useQuery(projectTriggersQueryOptions(projectId, rpc));
  return {
    triggers: selectAgentTriggers(query.data?.triggers, agentId),
    isPending: query.isPending,
  };
}

export function useAgentHasEnabledTrigger(
  projectId: string,
  rpc: ProjectRpcClient,
  agentId: string,
  enabled = true,
) {
  const query = useQuery({ ...projectTriggersQueryOptions(projectId, rpc), enabled });
  return enabled && selectAgentHasEnabledTrigger(query.data?.triggers, agentId);
}

export async function invalidateProjectTriggers(projectId: string): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: projectQueryKeys.triggers(projectId) });
}

export async function createAgentTrigger(
  projectId: string,
  rpc: ProjectRpcClient,
  agentId: string,
  data: TriggerCreateRequest,
): Promise<void> {
  await rpc.call("triggers.create", { agentId, ...data });
  await invalidateProjectTriggers(projectId);
}

export async function updateAgentTrigger(
  projectId: string,
  rpc: ProjectRpcClient,
  agentId: string,
  triggerId: string,
  data: TriggerUpdateRequest,
): Promise<void> {
  await rpc.call("triggers.update", { agentId, triggerId, ...data });
  await invalidateProjectTriggers(projectId);
}

export async function deleteAgentTrigger(
  projectId: string,
  rpc: ProjectRpcClient,
  agentId: string,
  triggerId: string,
): Promise<void> {
  await rpc.call("triggers.delete", { agentId, triggerId });
  await invalidateProjectTriggers(projectId);
}

export async function resetAgentTriggerBinding(
  projectId: string,
  rpc: ProjectRpcClient,
  agentId: string,
  triggerId: string,
): Promise<TriggerEntry | null> {
  const result = await rpc.call("triggers.resetBinding", { agentId, triggerId });
  await invalidateProjectTriggers(projectId);
  return result;
}
