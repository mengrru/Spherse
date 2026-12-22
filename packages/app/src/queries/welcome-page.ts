import { useQuery } from "@tanstack/react-query";
import type { ResourceClient } from "../lib/rpc/resource-client";
import type { ProjectRpcClient } from "../lib/rpc/typed";
import { usePreviewTicketStatus } from "../stores/preview-ticket-store";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";

export type WelcomePageResolution = { path: string | null };

export const WELCOME_PAGE_CONFIG_PATH = ".spherse/project.yaml";

async function probePreviewPath(resources: ResourceClient, target: string): Promise<boolean> {
  const url = resources.getPreviewUrl(target);
  if (!url) throw new Error("Preview ticket unavailable");
  const res = await fetch(url);
  return res.ok;
}

async function resolveWelcomePage(
  rpc: ProjectRpcClient,
  resources: ResourceClient,
): Promise<WelcomePageResolution> {
  const settings = await rpc.call("settings.getWelcomePage");
  if (!settings.path) {
    const ok = await probePreviewPath(resources, "index.html");
    return { path: ok ? "index.html" : null };
  }

  const ok = await probePreviewPath(resources, settings.path);
  return { path: ok ? settings.path : null };
}

export function welcomePageQueryOptions(
  projectId: string,
  rpc: ProjectRpcClient,
  resources: ResourceClient,
  enabled = true,
) {
  return {
    queryKey: projectQueryKeys.welcomePage(projectId),
    queryFn: () => resolveWelcomePage(rpc, resources),
    gcTime: Number.POSITIVE_INFINITY,
    enabled,
  };
}

export function useWelcomePage(
  projectId: string,
  rpc: ProjectRpcClient,
  resources: ResourceClient,
) {
  const { ready } = usePreviewTicketStatus(projectId);
  return useQuery(welcomePageQueryOptions(projectId, rpc, resources, ready));
}

export async function invalidateWelcomePage(projectId: string): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: projectQueryKeys.welcomePage(projectId) });
}

export async function updateWelcomePageSettings(
  projectId: string,
  rpc: ProjectRpcClient,
  path: string | null,
): Promise<{ path: string | null }> {
  const result = await rpc.call("settings.updateWelcomePage", { path });
  await invalidateWelcomePage(projectId);
  return result;
}
