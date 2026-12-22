import { useQuery } from "@tanstack/react-query";
import type { ProjectRpcClient } from "../lib/rpc/typed";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";

export function useProjectSkills(projectId: string, rpc: ProjectRpcClient) {
  return useQuery({
    queryKey: projectQueryKeys.skills(projectId),
    queryFn: () => rpc.call("skills.list"),
  });
}

export function marketplaceSkillsQueryOptions(
  projectId: string,
  rpc: ProjectRpcClient,
  enabled: boolean,
) {
  return {
    queryKey: projectQueryKeys.marketplaceSkills(projectId),
    queryFn: () => rpc.call("skills.listMarketplace"),
    enabled,
    staleTime: 0,
  };
}

export function useMarketplaceSkills(
  projectId: string,
  rpc: ProjectRpcClient,
  enabled: boolean,
) {
  return useQuery(marketplaceSkillsQueryOptions(projectId, rpc, enabled));
}

export async function invalidateProjectSkillQueries(projectId: string): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: projectQueryKeys.skills(projectId) });
}

export async function invalidateMarketplaceQueries(projectId: string): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: projectQueryKeys.marketplaceSkills(projectId) });
}
