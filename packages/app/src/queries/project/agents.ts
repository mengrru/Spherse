import { useQuery } from "@tanstack/react-query";
import type { ProjectRpcClient } from "../../lib/rpc/typed";
import { queryClient } from "../client";
import { projectQueryKeys } from "../keys";
import type { AgentSummary } from "../../lib/types";
import { useAgentThemeStore } from "../../stores/agent-theme-store";
import { getProjectGeneration, isCurrentProjectGeneration } from "./lifecycle";
import { refreshProjectSessions } from "./sessions";

const EMPTY_AGENTS: AgentSummary[] = [];

export function useProjectAgents(projectId: string, rpc: ProjectRpcClient | null) {
  const agentsQuery = useQuery({
    queryKey: projectQueryKeys.agents(projectId),
    queryFn: () => rpc!.call("agents.list"),
    enabled: Boolean(projectId && rpc),
  });
  return {
    agents: agentsQuery.data ?? EMPTY_AGENTS,
    loading: agentsQuery.isPending,
    error: agentsQuery.error,
  };
}

export function useProjectAgentProfile(
  projectId: string,
  rpc: ProjectRpcClient | null,
  agentId: string | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: projectQueryKeys.agent(projectId, agentId ?? ""),
    queryFn: () => rpc!.call("agents.get", { id: agentId! }),
    enabled: Boolean(enabled && projectId && rpc && agentId),
  });
}

export function getCachedAgents(projectId: string): AgentSummary[] {
  return queryClient.getQueryData(projectQueryKeys.agents(projectId)) ?? EMPTY_AGENTS;
}

export async function ensureProjectAgents(
  projectId: string,
  rpc: ProjectRpcClient,
): Promise<AgentSummary[]> {
  return queryClient.ensureQueryData({
    queryKey: projectQueryKeys.agents(projectId),
    queryFn: () => rpc.call("agents.list"),
  });
}

export async function refreshProjectAgents(projectId: string): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: projectQueryKeys.agents(projectId) });
}

export async function refreshProjectAgentProfile(
  projectId: string,
  agentId?: string,
): Promise<void> {
  await queryClient.invalidateQueries({
    queryKey: agentId
      ? projectQueryKeys.agent(projectId, agentId)
      : projectQueryKeys.agentProfiles(projectId),
  });
}

export function removeProjectAgentProfile(projectId: string, agentId?: string): void {
  const queryKey = agentId
    ? projectQueryKeys.agent(projectId, agentId)
    : projectQueryKeys.agentProfiles(projectId);
  void queryClient.cancelQueries({ queryKey });
  queryClient.removeQueries({ queryKey });
}

export async function createProjectAgent(
  projectId: string,
  rpc: ProjectRpcClient,
  slug: string,
  content: string,
  themeContent?: string,
): Promise<void> {
  await rpc.call("agents.create", {
    slugBase: slug,
    content,
    ...(themeContent !== undefined ? { themeContent } : {}),
  });
  await refreshProjectAgents(projectId);
  await refreshProjectSessions(projectId);
}

export async function updateProjectAgent(
  projectId: string,
  rpc: ProjectRpcClient,
  agentId: string,
  content: string,
  themeContent?: string,
): Promise<void> {
  const generation = getProjectGeneration(projectId);
  const previousSlug = getCachedAgents(projectId).find((a) => a.id === agentId)?.slug;
  await rpc.call("agents.update", {
    id: agentId,
    content,
    ...(themeContent !== undefined ? { themeContent } : {}),
  });
  if (!isCurrentProjectGeneration(projectId, generation)) return;
  if (themeContent !== undefined) {
    if (previousSlug) {
      useAgentThemeStore.getState().bumpAgent(projectId, previousSlug);
    } else {
      useAgentThemeStore.getState().bumpProject(projectId);
    }
  }
  await refreshProjectAgents(projectId);
  await refreshProjectAgentProfile(projectId, agentId);
}

export async function deleteProjectAgent(
  projectId: string,
  rpc: ProjectRpcClient,
  agentId: string,
): Promise<void> {
  const generation = getProjectGeneration(projectId);
  const deletedSlug = getCachedAgents(projectId).find((a) => a.id === agentId)?.slug;
  await rpc.call("agents.delete", { id: agentId });
  if (!isCurrentProjectGeneration(projectId, generation)) return;
  if (deletedSlug) {
    useAgentThemeStore.getState().bumpAgent(projectId, deletedSlug);
  } else {
    useAgentThemeStore.getState().bumpProject(projectId);
  }
  await refreshProjectAgents(projectId);
  removeProjectAgentProfile(projectId, agentId);
}
