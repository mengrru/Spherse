import { useEffect } from "react";
import { useHostBridgeOrNull } from "../context/host-bridge-context";
import { resolveProjectRelativeAsset } from "../lib/html-sandbox";
import { getRegisteredSdkIframe } from "./iframe-registry";
import { isAllowedSdkOrigin } from "./use-spherse-message-listener";

const MAX_INFLIGHT_PER_FRAME = 32;

interface PreviewFetchRequestMessage {
  type: "spherse:preview-fetch";
  requestId: string;
  path: string;
  range?: string | null;
}

export function usePreviewFetchBridge(projectId: string): void {
  const bridge = useHostBridgeOrNull();

  useEffect(() => {
    const sandbox = bridge?.previewSandbox;
    if (!sandbox) return;

    const inflightBySource = new WeakMap<MessageEventSource, number>();

    const handler = (event: MessageEvent) => {
      const data = event.data as PreviewFetchRequestMessage | null;
      if (
        !data
        || data.type !== "spherse:preview-fetch"
        || typeof data.requestId !== "string"
        || typeof data.path !== "string"
        || !event.source
        || !("postMessage" in event.source)
      ) {
        return;
      }
      const entry = getRegisteredSdkIframe(event.source);
      if (!entry || entry.projectId !== projectId) return;
      const expectedOrigin =
        entry.sandboxOrigin !== undefined
          ? entry.sandboxOrigin
          : sandbox.getActiveSandboxOrigin();
      if (!isAllowedSdkOrigin(event.origin, expectedOrigin)) return;

      const source = event.source as WindowProxy;
      const targetOrigin = expectedOrigin ?? "*";
      const currentInflight = inflightBySource.get(event.source) ?? 0;
      if (currentInflight >= MAX_INFLIGHT_PER_FRAME) {
        source.postMessage(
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
        source.postMessage(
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

      inflightBySource.set(event.source, currentInflight + 1);
      void sandbox
        .readPreviewResource(projectId, resolvedPath, { range: data.range ?? null })
        .then((res) => {
          const headers: Record<string, string> = {
            ...(res.headers ?? {}),
            "Content-Type": res.contentType,
          };
          const bodyCopy = res.body.slice(0);
          source.postMessage(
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
          source.postMessage(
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
          const next = (inflightBySource.get(event.source!) ?? 1) - 1;
          if (next <= 0) inflightBySource.delete(event.source!);
          else inflightBySource.set(event.source!, next);
        });
    };

    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, [bridge?.previewSandbox, projectId]);
}
