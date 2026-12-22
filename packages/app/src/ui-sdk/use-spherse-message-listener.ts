import { useContext, useEffect } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { dispatchAction } from "./registry";
import { checkRateLimit } from "./rate-limit";
import { getRegisteredSdkIframe } from "./iframe-registry";
import { respond } from "./respond";
import type { ActionContext } from "./types";
import type { ResourceClient } from "../lib/rpc/resource-client";
import type { ProjectRpcClient } from "../lib/rpc/typed";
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
  rpc: ProjectRpcClient | null,
  resources: ResourceClient | null = null,
): void {
  const navigate = useNavigate();
  const bridge = useHostBridge();
  const queryClient = useContext(QueryClientContext);

  useEffect(() => {
    if (!rpc) return;

    const handler = (event: MessageEvent) => {
      if (event.data?.type !== "spherse:action") return;
      if (typeof event.data.action !== "string") return;
      const entry = getRegisteredSdkIframe(event.source);
      if (!entry || entry.projectId !== projectId) return;
      const expectedOrigin =
        entry.sandboxOrigin !== undefined
          ? entry.sandboxOrigin
          : (bridge.previewSandbox?.getActiveSandboxOrigin() ?? null);
      if (!isAllowedSdkOrigin(event.origin, expectedOrigin)) return;

      const ctx: ActionContext = {
        navigate,
        projectId,
        rpc,
        resources,
        source: event.source,
        targetOrigin: expectedOrigin ?? "*",
        requestId: typeof event.data.requestId === "string" ? event.data.requestId : undefined,
        container: entry.container ?? "content-preview",
        featureEnv: getFeatureEnv(
          bridge.surface,
          queryClient ? getRuntimeCapabilities(projectId, queryClient) : null,
          bridge.channel,
        ),
        openExternal: bridge.openExternal,
        saveBlob: bridge.saveBlob,
        hostBridge: bridge,
      };

      if (!checkRateLimit(event.data.action, event.source)) {
        respond(ctx, false, { error: "rate_limited" });
        return;
      }

      void dispatchAction(
        event.data.action,
        event.data.params ?? {},
        ctx,
      );
    };

    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, [navigate, projectId, rpc, resources, queryClient, bridge]);
}
