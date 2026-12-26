import { useCallback, useContext } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { dispatchAction } from "./registry";
import { checkRateLimit } from "./rate-limit";
import { respond } from "./respond";
import type { ActionContext } from "./types";
import type { ResourceClient } from "../lib/rpc/resource-client";
import type { ProjectRpcClient } from "../lib/rpc/typed";
import { useHostBridge } from "../context/host-bridge-context";
import { getFeatureEnv } from "../lib/feature-registry";
import { getRuntimeCapabilities } from "../queries/capabilities";
import {
  isAllowedSdkOrigin,
  useSdkMessageRouter,
  type VerifiedSdkMessage,
} from "./use-sdk-message-router";

export { isAllowedSdkOrigin };

export function useActionMessageHandler(
  projectId: string,
  rpc: ProjectRpcClient | null,
  resources: ResourceClient | null = null,
): (msg: VerifiedSdkMessage) => void {
  const navigate = useNavigate();
  const bridge = useHostBridge();
  const queryClient = useContext(QueryClientContext);

  return useCallback(
    ({ event, entry, source, targetOrigin }: VerifiedSdkMessage) => {
      if (!rpc) return;
      if (typeof event.data?.action !== "string") return;

      const ctx: ActionContext = {
        navigate,
        projectId,
        rpc,
        resources,
        source,
        targetOrigin,
        requestId: typeof event.data.requestId === "string" ? event.data.requestId : undefined,
        container: entry.container ?? "content-preview",
        runtime: entry.runtime ?? null,
        featureEnv: getFeatureEnv(
          bridge.surface,
          queryClient ? getRuntimeCapabilities(projectId, queryClient) : null,
          bridge.channel,
        ),
        openExternal: bridge.openExternal,
        saveBlob: bridge.saveBlob,
        hostBridge: bridge,
      };

      if (!checkRateLimit(event.data.action, source)) {
        respond(ctx, false, { error: "rate_limited" });
        return;
      }

      void dispatchAction(event.data.action, event.data.params ?? {}, ctx);
    },
    [navigate, projectId, rpc, resources, queryClient, bridge],
  );
}

export function useSpherseMessageListener(
  projectId: string,
  rpc: ProjectRpcClient | null,
  resources: ResourceClient | null = null,
): void {
  const onAction = useActionMessageHandler(projectId, rpc, resources);
  useSdkMessageRouter(projectId, { onAction });
}
