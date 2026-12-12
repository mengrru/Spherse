/* eslint-disable no-redeclare */
import { useMemo } from "react";
import { useAppStore } from "../stores/app-store";
import { getPreviewTicket } from "../stores/preview-ticket-store";
import type { ApiClient, GlobalApiClient } from "./api";
import { createRpcApiClient, createRpcGlobalApiClient } from "./rpc/api-adapter";
import { getSharedRpcClient } from "./rpc/shared";

function rpcAccessTokenFor(baseUrl: string): () => string | null {
  return () => {
    const live = useAppStore.getState().connection;
    return live.baseUrl === baseUrl ? live.accessToken : null;
  };
}

export function useApiClient(projectId: string): ApiClient;
export function useApiClient(projectId: string | null | undefined): ApiClient | null;
export function useApiClient(projectId: string | null | undefined): ApiClient | null {
  const baseUrl = useAppStore((s) => s.connection.baseUrl);
  const accessToken = useAppStore((s) => s.connection.accessToken);
  return useMemo(
    () =>
      projectId
        ? createRpcApiClient(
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

export function useGlobalApiClient(): GlobalApiClient | null {
  const baseUrl = useAppStore((s) => s.connection.baseUrl);
  const accessToken = useAppStore((s) => s.connection.accessToken);
  return useMemo(
    () =>
      baseUrl
        ? createRpcGlobalApiClient(
            baseUrl,
            accessToken,
            getSharedRpcClient(baseUrl, rpcAccessTokenFor(baseUrl)),
          )
        : null,
    [baseUrl, accessToken],
  );
}

export function useConnection() {
  return useAppStore((s) => s.connection);
}
