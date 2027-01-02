import { useQuery } from "@tanstack/react-query";
import type {
  SyncConflictChoiceContract,
  SyncCycleResultContract,
  SyncListCloudSpacesResponse,
  SyncPullCloudSpaceResponse,
  SyncResolveConflictResponse,
  SyncStatusSnapshotContract,
} from "@spherse/contracts";
import type { GlobalRpcClient, ProjectRpcClient } from "../lib/rpc/typed";
import { queryClient } from "./client";
import { cloudSyncQueryKeys, projectQueryKeys } from "./keys";
import { getProjectGeneration, isCurrentProjectGeneration } from "./project/lifecycle";

export function useCloudSyncStatus(
  projectId: string | null,
  rpc: ProjectRpcClient | null,
  enabled = true,
) {
  return useQuery({
    queryKey: projectQueryKeys.cloudSync(projectId ?? ""),
    queryFn: () => rpc!.call("sync.getStatus"),
    enabled: Boolean(enabled && projectId && rpc),
  });
}

export function setCloudSyncStatusCache(
  projectId: string,
  status: SyncStatusSnapshotContract,
  generation?: number,
): void {
  if (generation !== undefined && !isCurrentProjectGeneration(projectId, generation)) {
    return;
  }
  queryClient.setQueryData(projectQueryKeys.cloudSync(projectId), status);
}

export async function invalidateCloudSyncStatus(
  projectId: string,
  generation?: number,
): Promise<void> {
  if (generation !== undefined && !isCurrentProjectGeneration(projectId, generation)) {
    return;
  }
  await queryClient.invalidateQueries({ queryKey: projectQueryKeys.cloudSync(projectId) });
}

export function useCloudSpaces(rpc: GlobalRpcClient | null, enabled: boolean) {
  return useQuery<SyncListCloudSpacesResponse>({
    queryKey: cloudSyncQueryKeys.spaces(),
    queryFn: () => rpc!.call("sync.listCloudSpaces"),
    enabled: Boolean(enabled && rpc),
    staleTime: 0,
  });
}

export async function invalidateCloudSpaces(): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: cloudSyncQueryKeys.spaces() });
}

export async function enableCloudSync(
  projectId: string,
  rpc: ProjectRpcClient,
  spaceName?: string,
): Promise<SyncCycleResultContract> {
  const generation = getProjectGeneration(projectId);
  const result = await rpc.call(
    "sync.enable",
    spaceName !== undefined ? { spaceName } : undefined,
  );
  await Promise.all([invalidateCloudSyncStatus(projectId, generation), invalidateCloudSpaces()]);
  return result;
}

export async function bindCloudSync(
  projectId: string,
  rpc: ProjectRpcClient,
  cloudSpaceId: string,
): Promise<SyncCycleResultContract> {
  const generation = getProjectGeneration(projectId);
  const result = await rpc.call("sync.bind", { cloudSpaceId });
  await Promise.all([invalidateCloudSyncStatus(projectId, generation), invalidateCloudSpaces()]);
  return result;
}

export async function unbindCloudSync(
  projectId: string,
  rpc: ProjectRpcClient,
): Promise<void> {
  const generation = getProjectGeneration(projectId);
  await rpc.call("sync.unbind");
  await Promise.all([invalidateCloudSyncStatus(projectId, generation), invalidateCloudSpaces()]);
}

export async function deleteCloudSpace(
  projectId: string,
  rpc: ProjectRpcClient,
): Promise<void> {
  const generation = getProjectGeneration(projectId);
  await rpc.call("sync.deleteCloudSpace");
  await Promise.all([invalidateCloudSyncStatus(projectId, generation), invalidateCloudSpaces()]);
}

export async function triggerSyncNow(
  projectId: string,
  rpc: ProjectRpcClient,
): Promise<SyncCycleResultContract> {
  const generation = getProjectGeneration(projectId);
  const result = await rpc.call("sync.syncNow");
  await invalidateCloudSyncStatus(projectId, generation);
  return result;
}

export async function resolveSyncConflict(
  projectId: string,
  rpc: ProjectRpcClient,
  canonicalPath: string,
  choice: SyncConflictChoiceContract,
): Promise<SyncResolveConflictResponse> {
  const generation = getProjectGeneration(projectId);
  const response = await rpc.call("sync.resolveConflict", { canonicalPath, choice });
  setCloudSyncStatusCache(projectId, response.status, generation);
  return response;
}

export async function pullCloudSpace(
  rpc: GlobalRpcClient,
  cloudSpaceId: string,
): Promise<SyncPullCloudSpaceResponse> {
  const res = await rpc.call("sync.pullCloudSpace", { cloudSpaceId });
  await invalidateCloudSpaces();
  return res;
}
