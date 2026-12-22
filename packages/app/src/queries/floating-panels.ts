import { useQuery } from "@tanstack/react-query";
import type { ProjectRpcClient } from "../lib/rpc/typed";
import type {
  FloatingPanelDefaultPosition,
  FloatingPanelDefaultSize,
  FloatingPanelMutationResponse,
  FloatingPanelRemoveResponse,
  FloatingPanelsSettingsResponse,
} from "../lib/types";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";
import { getProjectGeneration, isCurrentProjectGeneration } from "./project/lifecycle";

export function floatingPanelsQueryOptions(
  projectId: string | null,
  rpc: ProjectRpcClient | null,
  enabled = true,
) {
  return {
    queryKey: projectQueryKeys.floatingPanels(projectId ?? ""),
    queryFn: () => {
      if (!rpc) throw new Error("RPC client unavailable");
      return rpc.call("settings.getFloatingPanels");
    },
    gcTime: Number.POSITIVE_INFINITY,
    enabled: enabled && projectId != null && rpc != null,
  };
}

export function useFloatingPanels(projectId: string | null, rpc: ProjectRpcClient | null) {
  return useQuery(floatingPanelsQueryOptions(projectId, rpc));
}

export async function invalidateFloatingPanels(projectId: string): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: projectQueryKeys.floatingPanels(projectId) });
}

function writeCacheIfCurrent(
  projectId: string,
  generation: number,
  panels: FloatingPanelsSettingsResponse["panels"],
): void {
  if (!isCurrentProjectGeneration(projectId, generation)) return;
  queryClient.setQueryData<FloatingPanelsSettingsResponse>(
    projectQueryKeys.floatingPanels(projectId),
    { ok: true, panels },
  );
}

export async function addFloatingPanelSetting(
  projectId: string,
  rpc: ProjectRpcClient,
  input: {
    path: string;
    name?: string;
    hidden?: boolean;
    defaultSize?: FloatingPanelDefaultSize;
    defaultPosition?: FloatingPanelDefaultPosition;
  },
): Promise<FloatingPanelMutationResponse> {
  const generation = getProjectGeneration(projectId);
  const result = await rpc.call("settings.addFloatingPanel", {
    path: input.path,
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.hidden !== undefined ? { hidden: input.hidden } : {}),
    ...(input.defaultSize !== undefined ? { defaultSize: input.defaultSize } : {}),
    ...(input.defaultPosition !== undefined ? { defaultPosition: input.defaultPosition } : {}),
  });
  writeCacheIfCurrent(projectId, generation, result.panels);
  return result;
}

export async function updateFloatingPanelSetting(
  projectId: string,
  rpc: ProjectRpcClient,
  id: string,
  patch: {
    path?: string;
    name?: string | null;
    hidden?: boolean;
    defaultSize?: FloatingPanelDefaultSize | null;
    defaultPosition?: FloatingPanelDefaultPosition | null;
  },
): Promise<FloatingPanelMutationResponse> {
  const generation = getProjectGeneration(projectId);
  const result = await rpc.call("settings.updateFloatingPanel", {
    id,
    ...(patch.path !== undefined ? { path: patch.path } : {}),
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.hidden !== undefined ? { hidden: patch.hidden } : {}),
    ...(patch.defaultSize !== undefined ? { defaultSize: patch.defaultSize } : {}),
    ...(patch.defaultPosition !== undefined ? { defaultPosition: patch.defaultPosition } : {}),
  });
  writeCacheIfCurrent(projectId, generation, result.panels);
  return result;
}

export async function removeFloatingPanelSetting(
  projectId: string,
  rpc: ProjectRpcClient,
  id: string,
): Promise<FloatingPanelRemoveResponse> {
  const generation = getProjectGeneration(projectId);
  const result = await rpc.call("settings.removeFloatingPanel", { id });
  writeCacheIfCurrent(projectId, generation, result.panels);
  return result;
}
