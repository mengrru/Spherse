import { useQuery } from "@tanstack/react-query";
import type { ProjectRpcClient } from "../lib/rpc/typed";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";
import { statProjectFile } from "./project-file-stat";

export type WelcomePageResolution = { path: string | null; watchPath: string };

export const WELCOME_PAGE_CONFIG_PATH = ".spherse/project.yaml";

const DEFAULT_WELCOME_PAGE_PATH = "index.html";

async function resolveWelcomePage(rpc: ProjectRpcClient): Promise<WelcomePageResolution> {
  const settings = await rpc.call("settings.getWelcomePage");
  const target = settings.path || DEFAULT_WELCOME_PAGE_PATH;
  const exists = await statProjectFile(rpc, target);
  return { path: exists ? target : null, watchPath: target };
}

export function welcomePageQueryOptions(
  projectId: string,
  rpc: ProjectRpcClient,
  enabled = true,
) {
  return {
    queryKey: projectQueryKeys.welcomePage(projectId),
    queryFn: () => resolveWelcomePage(rpc),
    gcTime: Number.POSITIVE_INFINITY,
    enabled,
  };
}

export function useWelcomePage(projectId: string, rpc: ProjectRpcClient) {
  return useQuery(welcomePageQueryOptions(projectId, rpc));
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
