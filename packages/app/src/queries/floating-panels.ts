import { useQuery } from "@tanstack/react-query";
import type { ApiClient } from "../lib/api";
import type {
  FloatingPanelMutationResponse,
  FloatingPanelRemoveResponse,
  FloatingPanelsSettingsResponse,
} from "../lib/types";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";
import { getProjectGeneration, isCurrentProjectGeneration } from "./project/lifecycle";

export function floatingPanelsQueryOptions(projectId: string, client: ApiClient, enabled = true) {
  return {
    queryKey: projectQueryKeys.floatingPanels(projectId),
    queryFn: () => client.getFloatingPanelSettings(),
    gcTime: Number.POSITIVE_INFINITY,
    enabled,
  };
}

export function useFloatingPanels(projectId: string | null, client: ApiClient | null) {
  return useQuery({
    queryKey: projectQueryKeys.floatingPanels(projectId ?? ""),
    queryFn: () => {
      if (!client) throw new Error("API client unavailable");
      return client.getFloatingPanelSettings();
    },
    gcTime: Number.POSITIVE_INFINITY,
    enabled: projectId != null && client != null,
  });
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
  client: ApiClient,
  input: { path: string; name?: string; hidden?: boolean },
): Promise<FloatingPanelMutationResponse> {
  const generation = getProjectGeneration(projectId);
  const result = await client.addFloatingPanel(input);
  writeCacheIfCurrent(projectId, generation, result.panels);
  return result;
}

export async function updateFloatingPanelSetting(
  projectId: string,
  client: ApiClient,
  id: string,
  patch: { path?: string; name?: string | null; hidden?: boolean },
): Promise<FloatingPanelMutationResponse> {
  const generation = getProjectGeneration(projectId);
  const result = await client.updateFloatingPanel(id, patch);
  writeCacheIfCurrent(projectId, generation, result.panels);
  return result;
}

export async function removeFloatingPanelSetting(
  projectId: string,
  client: ApiClient,
  id: string,
): Promise<FloatingPanelRemoveResponse> {
  const generation = getProjectGeneration(projectId);
  const result = await client.removeFloatingPanel(id);
  writeCacheIfCurrent(projectId, generation, result.panels);
  return result;
}
