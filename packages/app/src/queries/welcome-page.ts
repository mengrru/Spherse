import { useQuery } from "@tanstack/react-query";
import type { ApiClient } from "../lib/api";
import { usePreviewTicketStatus } from "../stores/preview-ticket-store";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";

export type WelcomePageResolution = { path: string | null };

export const WELCOME_PAGE_CONFIG_PATH = ".spherse/project.yaml";

async function probePreviewPath(client: ApiClient, target: string): Promise<boolean> {
  const url = client.getPreviewUrl(target);
  if (!url) throw new Error("Preview ticket unavailable");
  const res = await fetch(url);
  return res.ok;
}

async function resolveWelcomePage(client: ApiClient): Promise<WelcomePageResolution> {
  const settings = await client.getWelcomePageSettings();
  if (!settings.path) {
    const ok = await probePreviewPath(client, "index.html");
    return { path: ok ? "index.html" : null };
  }

  const ok = await probePreviewPath(client, settings.path);
  return { path: ok ? settings.path : null };
}

export function welcomePageQueryOptions(projectId: string, client: ApiClient, enabled = true) {
  return {
    queryKey: projectQueryKeys.welcomePage(projectId),
    queryFn: () => resolveWelcomePage(client),
    gcTime: Number.POSITIVE_INFINITY,
    enabled,
  };
}

export function useWelcomePage(projectId: string, client: ApiClient) {
  const { ready } = usePreviewTicketStatus(projectId);
  return useQuery(welcomePageQueryOptions(projectId, client, ready));
}

export async function invalidateWelcomePage(projectId: string): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: projectQueryKeys.welcomePage(projectId) });
}

export async function updateWelcomePageSettings(
  projectId: string,
  client: ApiClient,
  path: string | null,
): Promise<{ path: string | null }> {
  const result = await client.updateWelcomePageSettings(path);
  await invalidateWelcomePage(projectId);
  return result;
}
