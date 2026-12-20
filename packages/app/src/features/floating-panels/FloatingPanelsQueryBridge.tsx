import { useBusSubscription } from "../../hooks/useBusSubscription";
import { useReconnectedSync } from "../../hooks/useReconnectedSync";
import { useProjectCtx } from "../../context/project-context";
import { invalidateFloatingPanels } from "../../queries/floating-panels";

const PROJECT_CONFIG_PATH = ".spherse/project.yaml";

export function FloatingPanelsQueryBridge() {
  const { projectId } = useProjectCtx();

  useBusSubscription(projectId, "fs-watch", (_type, payload) => {
    const changedPath = (payload as { path?: string } | null)?.path?.replace(/\\/g, "/");
    if (changedPath !== PROJECT_CONFIG_PATH) return;
    void invalidateFloatingPanels(projectId);
  });

  useReconnectedSync(() => {
    void invalidateFloatingPanels(projectId);
  });

  return null;
}
