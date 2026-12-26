import { useCallback, useEffect, useRef } from "react";
import { useHostBridgeOrNull } from "../context/host-bridge-context";
import { resolveProjectRelativeAsset } from "../lib/html-sandbox";
import { useSdkMessageRouter, type VerifiedSdkMessage } from "./use-sdk-message-router";

const MAX_INFLIGHT_PER_FRAME = 32;

interface PreviewFetchRequestMessage {
  type: "spherse:preview-fetch";
  requestId: string;
  path: string;
  range?: string | null;
}

export function usePreviewFetchHandler(
  projectId: string,
): (msg: VerifiedSdkMessage) => void {
  const bridge = useHostBridgeOrNull();
  const sandbox = bridge?.previewSandbox;
  const inflightRef = useRef(new WeakMap<MessageEventSource, number>());

  useEffect(() => {
    inflightRef.current = new WeakMap<MessageEventSource, number>();
  }, [projectId, sandbox]);

  return useCallback(
    ({ event, entry, source, targetOrigin }: VerifiedSdkMessage) => {
      if (!sandbox) return;
      const data = event.data as PreviewFetchRequestMessage | null;
      if (
        !data
        || data.type !== "spherse:preview-fetch"
        || typeof data.requestId !== "string"
        || typeof data.path !== "string"
        || !("postMessage" in source)
      ) {
        return;
      }

      const win = source as WindowProxy;
      const inflightBySource = inflightRef.current;
      const currentInflight = inflightBySource.get(source) ?? 0;
      if (currentInflight >= MAX_INFLIGHT_PER_FRAME) {
        win.postMessage(
          {
            type: "spherse:preview-fetch-response",
            requestId: data.requestId,
            ok: false,
            status: 429,
            error: "Too many concurrent preview requests",
          },
          targetOrigin,
        );
        return;
      }

      const resolvedPath = resolveProjectRelativeAsset(data.path, entry.baseDir ?? "");
      if (!resolvedPath) {
        win.postMessage(
          {
            type: "spherse:preview-fetch-response",
            requestId: data.requestId,
            ok: false,
            status: 400,
            error: "Invalid relative preview path",
          },
          targetOrigin,
        );
        return;
      }

      inflightBySource.set(source, currentInflight + 1);
      void sandbox
        .readPreviewResource(projectId, resolvedPath, { range: data.range ?? null })
        .then((res) => {
          const headers: Record<string, string> = {
            ...(res.headers ?? {}),
            "Content-Type": res.contentType,
          };
          const bodyCopy = res.body.slice(0);
          win.postMessage(
            {
              type: "spherse:preview-fetch-response",
              requestId: data.requestId,
              ok: true,
              status: res.status,
              headers,
              body: bodyCopy,
            },
            targetOrigin,
            [bodyCopy],
          );
        })
        .catch(() => {
          win.postMessage(
            {
              type: "spherse:preview-fetch-response",
              requestId: data.requestId,
              ok: false,
              status: 500,
              error: "Preview resource read failed",
            },
            targetOrigin,
          );
        })
        .finally(() => {
          const next = (inflightBySource.get(source) ?? 1) - 1;
          if (next <= 0) inflightBySource.delete(source);
          else inflightBySource.set(source, next);
        });
    },
    [sandbox, projectId],
  );
}

export function usePreviewFetchBridge(projectId: string): void {
  const onPreviewFetch = usePreviewFetchHandler(projectId);
  useSdkMessageRouter(projectId, { onPreviewFetch });
}
