import { useQuery } from "@tanstack/react-query";
import type { ProjectRpcClient } from "../lib/rpc/typed";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";

export const THEME_SETTINGS_CSS_PATH = ".spherse/theme.css";

export function themeSettingsQueryOptions(
  projectId: string,
  rpc: ProjectRpcClient,
  enabled: boolean,
) {
  return {
    queryKey: projectQueryKeys.themeSettings(projectId),
    queryFn: () => rpc.call("settings.getTheme"),
    enabled,
    gcTime: Number.POSITIVE_INFINITY,
  };
}

export function useThemeSettings(projectId: string, rpc: ProjectRpcClient, enabled: boolean) {
  return useQuery(themeSettingsQueryOptions(projectId, rpc, enabled));
}

export async function invalidateThemeSettings(projectId: string): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: projectQueryKeys.themeSettings(projectId) });
}

export async function updateProjectThemeSettings(
  projectId: string,
  rpc: ProjectRpcClient,
  content: string,
): Promise<void> {
  await rpc.call("settings.updateTheme", { content });
  await invalidateThemeSettings(projectId);
}
