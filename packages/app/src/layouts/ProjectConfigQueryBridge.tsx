import { useProjectCtx } from "../context/project-context";
import { useBusSubscription } from "../hooks/useBusSubscription";
import { useReconnectedSync } from "../hooks/useReconnectedSync";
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

  useBusSubscription(projectId, "fs-watch", (_type, payload) => {
    const changedPath = (payload as { path?: string } | null)?.path?.replace(/\\/g, "/");
    if (changedPath !== PROJECT_CONFIG_PATH) return;
    invalidateProjectConfigQueries(projectId);
  });

  useReconnectedSync(() => {
    invalidateProjectConfigQueries(projectId);
  });

  return null;
}
