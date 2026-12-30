import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CONTENT_ERROR_CODES, RpcErrorCode } from "@spherse/contracts";
import type { TranslationKey } from "@spherse/i18n";
import { useI18n } from "@spherse/i18n/react";
import { RpcCallError } from "@spherse/rpc";
import { getRpcErrorDataCode, isRpcError } from "../../../lib/rpc/errors";
import type { ProjectRpcClient } from "../../../lib/rpc/typed";
import { DEFAULT_QUERY_RETRIES } from "../../../queries/client";
import { projectQueryKeys } from "../../../queries/keys";
import type { ContentResponse } from "../../../lib/types";
import { classifyFileKind } from "../file-kind";

class ContentNotFoundError extends Error {}

function contentErrorKey(err: unknown): TranslationKey {
  if (err instanceof ContentNotFoundError) return "content-browser.loadError.notFound";
  if (isRpcError(err, RpcErrorCode.AppAccessDenied)) return "content-browser.loadError.accessDenied";
  if (isRpcError(err, RpcErrorCode.AppNotFound)) return "content-browser.loadError.unavailable";
  if (isRpcError(err)) return "content-browser.loadError.failed";
  if (err instanceof TypeError) return "content-browser.loadError.network";
  return "content-browser.loadError.failed";
}

export function useContentFile(projectId: string, rpc: ProjectRpcClient, filePath: string) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const queryKey = projectQueryKeys.content(projectId, filePath);
  const { isImage, isVideo } = classifyFileKind(filePath);
  const useStatOnly = isImage || isVideo;
  const query = useQuery({
    queryKey,
    queryFn: async (): Promise<ContentResponse> => {
      try {
        if (useStatOnly) {
          const stat = await rpc.call("content.stat", { path: filePath });
          if (stat.isDirectory) {
            throw new RpcCallError("Path is a directory", RpcErrorCode.AppInvalidState);
          }
          return { path: filePath, content: "", binary: true };
        }
        return await rpc.call("content.read", { path: filePath });
      } catch (err) {
        if (getRpcErrorDataCode(err) === CONTENT_ERROR_CODES.FILE_NOT_FOUND) {
          throw new ContentNotFoundError();
        }
        throw err;
      }
    },
    retry: (failureCount, err) =>
      !(err instanceof ContentNotFoundError) &&
      !isRpcError(err, RpcErrorCode.AppInvalidState, RpcErrorCode.AppAccessDenied) &&
      failureCount < DEFAULT_QUERY_RETRIES,
  });

  return {
    content: query.data?.content ?? null,
    setContent: (content: string) => {
      queryClient.setQueryData<ContentResponse>(queryKey, (current) => ({
        path: current?.path ?? filePath,
        content,
        binary: current?.binary ?? false,
      }));
    },
    binary: query.data?.binary ?? false,
    loading: query.isPending,
    error: query.error ? t(contentErrorKey(query.error)) : null,
    notFound: query.error instanceof ContentNotFoundError,
    dataUpdatedAt: query.dataUpdatedAt,
    reload: () => {
      void query.refetch();
    },
  };
}
