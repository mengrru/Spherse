import { useQuery } from "@tanstack/react-query";
import type { ProjectRpcClient } from "../lib/rpc/typed";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";
import { statProjectFile } from "./project-file-stat";

export type CustomSidePanelResolution = { path: string | null };

async function resolveCustomSidePanel(rpc: ProjectRpcClient): Promise<CustomSidePanelResolution> {
  const settings = await rpc.call("settings.getSidePanel");
  if (!settings.path) return { path: null };
  const exists = await statProjectFile(rpc, settings.path);
  return { path: exists ? settings.path : null };
}

export function customSidePanelQueryOptions(
  projectId: string,
  rpc: ProjectRpcClient,
  enabled = true,
) {
  return {
    queryKey: projectQueryKeys.customSidePanel(projectId),
    queryFn: () => resolveCustomSidePanel(rpc),
    gcTime: Number.POSITIVE_INFINITY,
    enabled,
  };
}

export function useCustomSidePanel(projectId: string | null, rpc: ProjectRpcClient | null) {
  return useQuery({
    queryKey: projectQueryKeys.customSidePanel(projectId ?? ""),
    queryFn: () => {
      if (!rpc) throw new Error("RPC client unavailable");
      return resolveCustomSidePanel(rpc);
    },
    gcTime: Number.POSITIVE_INFINITY,
    enabled: projectId != null && rpc != null,
  });
}

export async function invalidateCustomSidePanel(projectId: string): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: projectQueryKeys.customSidePanel(projectId) });
}

export async function updateCustomSidePanelSettings(
  projectId: string,
  rpc: ProjectRpcClient,
  path: string | null,
): Promise<{ path: string | null }> {
  const result = await rpc.call("settings.updateSidePanel", { path });
  await invalidateCustomSidePanel(projectId);
  return result;
}
