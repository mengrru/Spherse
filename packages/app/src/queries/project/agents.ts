import { useQuery } from "@tanstack/react-query";
import type { ApiClient } from "../../lib/api";
import { queryClient } from "../client";
import { projectQueryKeys } from "../keys";
import type { AgentSummary } from "../../lib/types";
import { useAgentThemeStore } from "../../stores/agent-theme-store";
import { getProjectGeneration, isCurrentProjectGeneration } from "./lifecycle";
import { refreshProjectSessions } from "./sessions";

const EMPTY_AGENTS: AgentSummary[] = [];

export function useProjectAgents(projectId: string, client: ApiClient | null) {
  const agentsQuery = useQuery({
    queryKey: projectQueryKeys.agents(projectId),
    queryFn: () => client!.listAgents(),
    enabled: Boolean(projectId && client),
  });
  return {
    agents: agentsQuery.data ?? EMPTY_AGENTS,
    loading: agentsQuery.isPending,
    error: agentsQuery.error,
  };
}

export function useProjectAgentProfile(
  projectId: string,
  client: ApiClient | null,
  agentId: string | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: projectQueryKeys.agent(projectId, agentId ?? ""),
    queryFn: () => client!.getAgent(agentId!),
    enabled: Boolean(enabled && projectId && client && agentId),
  });
}

export function getCachedAgents(projectId: string): AgentSummary[] {
  return queryClient.getQueryData(projectQueryKeys.agents(projectId)) ?? EMPTY_AGENTS;
}

export async function ensureProjectAgents(projectId: string, client: ApiClient): Promise<AgentSummary[]> {
  return queryClient.ensureQueryData({
    queryKey: projectQueryKeys.agents(projectId),
    queryFn: () => client.listAgents(),
  });
}

export async function refreshProjectAgents(projectId: string): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: projectQueryKeys.agents(projectId) });
}

export async function createProjectAgent(
  projectId: string,
  client: ApiClient,
  slug: string,
  content: string,
  themeContent?: string,
): Promise<void> {
  await client.createAgent(slug, content, themeContent);
  await refreshProjectAgents(projectId);
  await refreshProjectSessions(projectId);
}

export async function updateProjectAgent(
  projectId: string,
  client: ApiClient,
  agentId: string,
  content: string,
  themeContent?: string,
): Promise<void> {
  const generation = getProjectGeneration(projectId);
  const previousSlug = getCachedAgents(projectId).find((a) => a.id === agentId)?.slug;
  await client.updateAgent(agentId, content, themeContent);
  if (!isCurrentProjectGeneration(projectId, generation)) return;
  if (themeContent !== undefined) {
    if (previousSlug) {
      useAgentThemeStore.getState().bumpAgent(projectId, previousSlug);
    } else {
      useAgentThemeStore.getState().bumpProject(projectId);
    }
  }
  await refreshProjectAgents(projectId);
  await queryClient.invalidateQueries({
    queryKey: projectQueryKeys.agent(projectId, agentId),
  });
}

export async function deleteProjectAgent(
  projectId: string,
  client: ApiClient,
  agentId: string,
): Promise<void> {
  const generation = getProjectGeneration(projectId);
  const deletedSlug = getCachedAgents(projectId).find((a) => a.id === agentId)?.slug;
  await client.deleteAgent(agentId);
  if (!isCurrentProjectGeneration(projectId, generation)) return;
  if (deletedSlug) {
    useAgentThemeStore.getState().bumpAgent(projectId, deletedSlug);
  } else {
    useAgentThemeStore.getState().bumpProject(projectId);
  }
  await refreshProjectAgents(projectId);
  await queryClient.invalidateQueries({
    queryKey: projectQueryKeys.agent(projectId, agentId),
  });
}
