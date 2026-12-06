import { useCallback } from "react";
import { useNavigate } from "react-router";
import { useHostBridge } from "../context/host-bridge-context";
import { useProjectCtx } from "../context/project-context";
import { useApiClient } from "../lib/use-connection";
import { getFeatureEnv } from "../lib/feature-registry";
import { dispatchAction } from "./registry";

export function useDispatchAction(): (action: string, params: Record<string, unknown>) => void | Promise<void> {
  const navigate = useNavigate();
  const { projectId } = useProjectCtx();
  const client = useApiClient(projectId);
  const { surface, openExternal } = useHostBridge();

  return useCallback(
    (action: string, params: Record<string, unknown>) =>
      dispatchAction(action, params, {
        navigate,
        projectId,
        client,
        featureEnv: getFeatureEnv(surface),
        openExternal,
      }),
    [navigate, projectId, client, surface, openExternal],
  );
}
