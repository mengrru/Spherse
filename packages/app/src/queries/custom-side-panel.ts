import { useQuery } from "@tanstack/react-query";
import { ApiError, type ApiClient } from "../lib/api";
import { usePreviewTicketStatus } from "../stores/preview-ticket-store";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";

export type CustomSidePanelResolution = { path: string | null };

async function resolveCustomSidePanel(client: ApiClient): Promise<CustomSidePanelResolution> {
  const settings = await client.getSidePanelSettings();
  if (!settings.path) return { path: null };
  try {
    const info = await client.stat(settings.path);
    return { path: info && !info.isDirectory ? settings.path : null };
  } catch (err) {
    if (err instanceof ApiError && (err.status === 404 || err.status === 403 || err.status === 400)) {
      return { path: null };
    }
    throw err;
  }
}

export function customSidePanelQueryOptions(projectId: string, client: ApiClient, enabled = true) {
  return {
    queryKey: projectQueryKeys.customSidePanel(projectId),
    queryFn: () => resolveCustomSidePanel(client),
    gcTime: Number.POSITIVE_INFINITY,
    enabled,
  };
}

export function useCustomSidePanel(projectId: string | null, client: ApiClient | null) {
  const { ready } = usePreviewTicketStatus(projectId);
  return useQuery({
    queryKey: projectQueryKeys.customSidePanel(projectId ?? ""),
    queryFn: () => {
      if (!client) throw new Error("API client unavailable");
      return resolveCustomSidePanel(client);
    },
    gcTime: Number.POSITIVE_INFINITY,
    enabled: projectId != null && client != null && ready,
  });
}

export async function invalidateCustomSidePanel(projectId: string): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: projectQueryKeys.customSidePanel(projectId) });
}

export async function updateCustomSidePanelSettings(
  projectId: string,
  client: ApiClient,
  path: string | null,
): Promise<{ path: string | null }> {
  const result = await client.updateSidePanelSettings(path);
  await invalidateCustomSidePanel(projectId);
  return result;
}
