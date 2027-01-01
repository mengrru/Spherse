import { useCallback, useEffect, useRef } from "react";
import { useProjectCtx } from "../context/project-context";
import { useBusSubscription } from "../hooks/useBusSubscription";
import { useReconnectedSync } from "../hooks/useReconnectedSync";
import { useProjectRpc } from "../lib/use-connection";
import { fetchAndSyncBasicInfo, invalidateBasicInfo } from "../queries/basic-info";
import { invalidateCustomSidePanel } from "../queries/custom-side-panel";
import { invalidateFloatingPanels } from "../queries/floating-panels";
import { invalidateWelcomePage } from "../queries/welcome-page";

export const PROJECT_CONFIG_PATH = ".spherse/project.yaml";

function invalidateProjectConfigQueries(projectId: string): void {
  void invalidateWelcomePage(projectId);
  void invalidateCustomSidePanel(projectId);
  void invalidateFloatingPanels(projectId);
}

export function ProjectConfigQueryBridge() {
  const { projectId } = useProjectCtx();
  const rpc = useProjectRpc(projectId);
  const rpcRef = useRef(rpc);

  useEffect(() => {
    rpcRef.current = rpc;
    if (!rpc) return;
    void fetchAndSyncBasicInfo(projectId, rpc).catch(() => undefined);
  }, [projectId, rpc]);

  const syncBasicInfo = useCallback(() => {
    const activeRpc = rpcRef.current;
    if (!activeRpc) {
      void invalidateBasicInfo(projectId);
      return;
    }
    void fetchAndSyncBasicInfo(projectId, activeRpc).catch(() => undefined);
  }, [projectId]);

  useBusSubscription(projectId, "fs-watch", (_type, payload) => {
    const changedPath = (payload as { path?: string } | null)?.path?.replace(/\\/g, "/");
    if (changedPath !== PROJECT_CONFIG_PATH) return;
    invalidateProjectConfigQueries(projectId);
    syncBasicInfo();
  });

  useReconnectedSync(() => {
    invalidateProjectConfigQueries(projectId);
    syncBasicInfo();
  });

  return null;
}
