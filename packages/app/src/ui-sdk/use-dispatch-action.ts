import { useCallback, useContext } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { useHostBridge } from "../context/host-bridge-context";
import { useProjectCtx } from "../context/project-context";
import { useApiClient } from "../lib/use-connection";
import { getFeatureEnv } from "../lib/feature-registry";
import { getRuntimeCapabilities } from "../queries/capabilities";
import { dispatchAction } from "./registry";

export function useDispatchAction(): (action: string, params: Record<string, unknown>) => void | Promise<void> {
  const navigate = useNavigate();
  const { projectId } = useProjectCtx();
  const client = useApiClient(projectId);
  const queryClient = useContext(QueryClientContext);
  const bridge = useHostBridge();

  return useCallback(
    (action: string, params: Record<string, unknown>) =>
      dispatchAction(action, params, {
        navigate,
        projectId,
        client,
        featureEnv: getFeatureEnv(
          bridge.surface,
          queryClient ? getRuntimeCapabilities(projectId, queryClient) : null,
          bridge.channel,
        ),
        openExternal: bridge.openExternal,
        saveBlob: bridge.saveBlob,
        hostBridge: bridge,
      }),
    [navigate, projectId, client, queryClient, bridge],
  );
}
