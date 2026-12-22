/* eslint-disable no-redeclare */
import { useMemo } from "react";
import { useAppStore } from "../stores/app-store";
import { getPreviewTicket } from "../stores/preview-ticket-store";
import { createResourceClient, type ResourceClient } from "./rpc/resource-client";
import { getSharedRpcClient } from "./rpc/shared";
import {
  createGlobalRpcClient,
  createProjectRpcClient,
  type GlobalRpcClient,
  type ProjectRpcClient,
} from "./rpc/typed";

function rpcAccessTokenFor(baseUrl: string): () => string | null {
  return () => {
    const live = useAppStore.getState().connection;
    return live.baseUrl === baseUrl ? live.accessToken : null;
  };
}

export function useProjectRpc(projectId: string): ProjectRpcClient;
export function useProjectRpc(projectId: string | null | undefined): ProjectRpcClient | null;
export function useProjectRpc(projectId: string | null | undefined): ProjectRpcClient | null {
  const baseUrl = useAppStore((s) => s.connection.baseUrl);
  return useMemo(
    () =>
      projectId
        ? createProjectRpcClient(projectId, getSharedRpcClient(baseUrl, rpcAccessTokenFor(baseUrl)))
        : null,
    [baseUrl, projectId],
  );
}

export function useGlobalRpc(): GlobalRpcClient | null {
  const baseUrl = useAppStore((s) => s.connection.baseUrl);
  return useMemo(
    () =>
      baseUrl
        ? createGlobalRpcClient(getSharedRpcClient(baseUrl, rpcAccessTokenFor(baseUrl)))
        : null,
    [baseUrl],
  );
}

export function useResourceClient(projectId: string): ResourceClient;
export function useResourceClient(projectId: string | null | undefined): ResourceClient | null;
export function useResourceClient(projectId: string | null | undefined): ResourceClient | null {
  const baseUrl = useAppStore((s) => s.connection.baseUrl);
  const accessToken = useAppStore((s) => s.connection.accessToken);
  return useMemo(
    () =>
      projectId
        ? createResourceClient(
            baseUrl,
            projectId,
            accessToken,
            getSharedRpcClient(baseUrl, rpcAccessTokenFor(baseUrl)),
            () => getPreviewTicket(baseUrl, projectId),
          )
        : null,
    [baseUrl, accessToken, projectId],
  );
}

export function useConnection() {
  return useAppStore((s) => s.connection);
}
