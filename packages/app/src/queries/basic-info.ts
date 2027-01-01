import { useQuery } from "@tanstack/react-query";
import type { ProjectRpcClient } from "../lib/rpc/typed";
import type { BasicInfoSettingsResponse } from "../lib/types";
import { useAppStore } from "../stores/app-store";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";
import { getProjectGeneration, isCurrentProjectGeneration } from "./project/lifecycle";

const basicInfoSeqByProject = new Map<string, number>();

function nextBasicInfoSeq(projectId: string): number {
  const next = (basicInfoSeqByProject.get(projectId) ?? 0) + 1;
  basicInfoSeqByProject.set(projectId, next);
  return next;
}

function isLatestBasicInfoSeq(projectId: string, seq: number): boolean {
  return basicInfoSeqByProject.get(projectId) === seq;
}

function applyBasicInfoIfCurrent(
  projectId: string,
  generation: number,
  seq: number,
  result: BasicInfoSettingsResponse,
  writeQueryCache: boolean,
): void {
  if (!isCurrentProjectGeneration(projectId, generation)) return;
  if (!isLatestBasicInfoSeq(projectId, seq)) return;
  if (writeQueryCache) {
    queryClient.setQueryData<BasicInfoSettingsResponse>(
      projectQueryKeys.basicInfo(projectId),
      result,
    );
  }
  useAppStore.getState().setProjectName(projectId, result.name);
}

export function basicInfoQueryOptions(
  projectId: string | null,
  rpc: ProjectRpcClient | null,
  enabled = true,
) {
  return {
    queryKey: projectQueryKeys.basicInfo(projectId ?? ""),
    queryFn: async (): Promise<BasicInfoSettingsResponse> => {
      if (!projectId || !rpc) throw new Error("RPC client unavailable");
      const generation = getProjectGeneration(projectId);
      const seq = nextBasicInfoSeq(projectId);
      const result = await rpc.call("settings.getBasicInfo");
      if (!isCurrentProjectGeneration(projectId, generation) || !isLatestBasicInfoSeq(projectId, seq)) {
        return (
          queryClient.getQueryData<BasicInfoSettingsResponse>(projectQueryKeys.basicInfo(projectId)) ??
          result
        );
      }
      applyBasicInfoIfCurrent(projectId, generation, seq, result, false);
      return result;
    },
    gcTime: Number.POSITIVE_INFINITY,
    enabled: enabled && projectId != null && rpc != null,
  };
}

export function useBasicInfoSettings(
  projectId: string | null,
  rpc: ProjectRpcClient | null,
  enabled = true,
) {
  return useQuery(basicInfoQueryOptions(projectId, rpc, enabled));
}

export async function invalidateBasicInfo(projectId: string): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: projectQueryKeys.basicInfo(projectId) });
}

export async function fetchAndSyncBasicInfo(
  projectId: string,
  rpc: ProjectRpcClient,
): Promise<BasicInfoSettingsResponse> {
  const generation = getProjectGeneration(projectId);
  const seq = nextBasicInfoSeq(projectId);
  void queryClient.cancelQueries({ queryKey: projectQueryKeys.basicInfo(projectId) });
  const result = await rpc.call("settings.getBasicInfo");
  applyBasicInfoIfCurrent(projectId, generation, seq, result, true);
  return result;
}

export async function updateBasicInfoSettings(
  projectId: string,
  rpc: ProjectRpcClient,
  name: string,
): Promise<BasicInfoSettingsResponse> {
  const generation = getProjectGeneration(projectId);
  const seq = nextBasicInfoSeq(projectId);
  void queryClient.cancelQueries({ queryKey: projectQueryKeys.basicInfo(projectId) });
  const result = await rpc.call("settings.updateBasicInfo", { name });
  applyBasicInfoIfCurrent(projectId, generation, seq, result, true);
  return result;
}
