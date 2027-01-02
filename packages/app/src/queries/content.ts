import { useQuery } from "@tanstack/react-query";
import type { ProjectRpcClient } from "../lib/rpc/typed";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";

function directoryQueryOptions(projectId: string, rpc: ProjectRpcClient, dirPath: string) {
  return {
    queryKey: projectQueryKeys.directory(projectId, dirPath),
    queryFn: () => rpc.call("content.list", dirPath ? { path: dirPath } : undefined),
  };
}

export function useProjectDirectory(
  projectId: string,
  rpc: ProjectRpcClient,
  dirPath: string,
  options?: { enabled?: boolean },
) {
  return useQuery({
    ...directoryQueryOptions(projectId, rpc, dirPath),
    enabled: options?.enabled,
  });
}

export function useProjectFileTree(
  projectId: string,
  rpc: ProjectRpcClient,
  options?: { enabled?: boolean },
) {
  return useQuery({
    queryKey: projectQueryKeys.fileTree(projectId),
    queryFn: () => rpc.call("content.fileTree"),
    enabled: options?.enabled,
  });
}

export function contentKeyMatchesChangedPath(
  queryKey: readonly unknown[],
  projectId: string,
  changedPath: string,
): boolean {
  if (queryKey[0] !== "projects" || queryKey[1] !== projectId || queryKey[2] !== "content") {
    return false;
  }
  const filePath = queryKey[3];
  if (typeof filePath !== "string") return false;
  return filePath === changedPath || filePath.startsWith(`${changedPath}/`);
}

function parentDirOf(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? "" : path.slice(0, idx);
}

export function directoryKeyMatchesChangedPath(
  queryKey: readonly unknown[],
  projectId: string,
  changedPath: string,
): boolean {
  if (queryKey[0] !== "projects" || queryKey[1] !== projectId || queryKey[2] !== "directories") {
    return false;
  }
  const dirPath = queryKey[3];
  if (typeof dirPath !== "string") return false;
  if (dirPath === changedPath || dirPath.startsWith(`${changedPath}/`)) return true;
  return dirPath === parentDirOf(changedPath);
}

export async function invalidateProjectFileQueries(projectId: string, changedPath?: string): Promise<void> {
  const invalidations: Promise<void>[] = [];
  if (changedPath) {
    const normalizedPath = changedPath.replace(/\\/g, "/");
    invalidations.push(
      queryClient.invalidateQueries({
        predicate: (query) =>
          contentKeyMatchesChangedPath(query.queryKey, projectId, normalizedPath) ||
          directoryKeyMatchesChangedPath(query.queryKey, projectId, normalizedPath),
      }),
    );
  } else {
    invalidations.push(queryClient.invalidateQueries({
      queryKey: ["projects", projectId, "content"],
    }), queryClient.invalidateQueries({
      queryKey: projectQueryKeys.directories(projectId),
    }));
  }
  invalidations.push(
    queryClient.invalidateQueries({ queryKey: projectQueryKeys.fileTree(projectId) }),
  );
  await Promise.all(invalidations);
}

export async function invalidateProjectFileQueriesBatch(
  projectId: string,
  changedPaths: readonly string[],
): Promise<void> {
  if (changedPaths.length === 0) return;
  const normalized = [...new Set(changedPaths.map((p) => p.replace(/\\/g, "/")))];
  await Promise.all([
    queryClient.invalidateQueries({
      predicate: (query) =>
        normalized.some(
          (path) =>
            contentKeyMatchesChangedPath(query.queryKey, projectId, path) ||
            directoryKeyMatchesChangedPath(query.queryKey, projectId, path),
        ),
    }),
    queryClient.invalidateQueries({ queryKey: projectQueryKeys.fileTree(projectId) }),
  ]);
}
