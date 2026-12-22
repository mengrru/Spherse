import { useQuery } from "@tanstack/react-query";
import { RpcErrorCode } from "@spherse/contracts";
import { isRpcError } from "../lib/rpc/errors";
import type { ProjectRpcClient } from "../lib/rpc/typed";
import { usePreviewTicketStatus } from "../stores/preview-ticket-store";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";

export type CustomSidePanelResolution = { path: string | null };

async function resolveCustomSidePanel(rpc: ProjectRpcClient): Promise<CustomSidePanelResolution> {
  const settings = await rpc.call("settings.getSidePanel");
  if (!settings.path) return { path: null };
  try {
    const info = await rpc.call("content.stat", { path: settings.path });
    return { path: info && !info.isDirectory ? settings.path : null };
  } catch (err) {
    if (
      isRpcError(
        err,
        RpcErrorCode.AppNotFound,
        RpcErrorCode.AppAccessDenied,
        RpcErrorCode.InvalidParams,
      )
    ) {
      return { path: null };
    }
    throw err;
  }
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
  const { ready } = usePreviewTicketStatus(projectId);
  return useQuery({
    queryKey: projectQueryKeys.customSidePanel(projectId ?? ""),
    queryFn: () => {
      if (!rpc) throw new Error("RPC client unavailable");
      return resolveCustomSidePanel(rpc);
    },
    gcTime: Number.POSITIVE_INFINITY,
    enabled: projectId != null && rpc != null && ready,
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
