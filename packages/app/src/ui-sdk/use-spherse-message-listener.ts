import { useContext, useEffect } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { dispatchAction } from "./registry";
import { checkRateLimit } from "./rate-limit";
import { isRegisteredSdkIframe } from "./iframe-registry";
import type { ActionContext } from "./types";
import type { ApiClient } from "../lib/api";
import { useHostBridge } from "../context/host-bridge-context";
import { getFeatureEnv } from "../lib/feature-registry";
import { getRuntimeCapabilities } from "../queries/capabilities";

export function isAllowedSdkOrigin(
  eventOrigin: string,
  expectedSandboxOrigin: string | null,
): boolean {
  if (expectedSandboxOrigin) {
    return eventOrigin === expectedSandboxOrigin;
  }
  return eventOrigin === "null";
}

export function useSpherseMessageListener(
  projectId: string,
  client: ApiClient | null,
): void {
  const navigate = useNavigate();
  const bridge = useHostBridge();
  const queryClient = useContext(QueryClientContext);

  useEffect(() => {
    if (!client) return;

    const handler = (event: MessageEvent) => {
      if (event.data?.type !== "spherse:action") return;
      if (typeof event.data.action !== "string") return;
      const sandboxOrigin = bridge.previewSandbox?.getActiveSandboxOrigin() ?? null;
      if (!isAllowedSdkOrigin(event.origin, sandboxOrigin)) return;
      if (!isRegisteredSdkIframe(event.source, projectId)) return;
      if (!checkRateLimit(event.data.action)) return;
      const ctx: ActionContext = {
        navigate,
        projectId,
        client,
        source: event.source,
        targetOrigin: sandboxOrigin ?? "*",
        requestId: event.data.requestId,
        featureEnv: getFeatureEnv(
          bridge.surface,
          queryClient ? getRuntimeCapabilities(projectId, queryClient) : null,
          bridge.channel,
        ),
        openExternal: bridge.openExternal,
      };
      void dispatchAction(
        event.data.action,
        event.data.params ?? {},
        ctx,
      );
    };

    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, [navigate, projectId, client, queryClient, bridge.surface, bridge.channel, bridge.openExternal, bridge.previewSandbox]);
}
