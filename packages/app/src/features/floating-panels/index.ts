import { useCallback } from "react";
import { useFloatingPanelsStore } from "./store";

export { FloatingPanelsManager } from "./FloatingPanelsManager";
export { FloatingPanelsQueryBridge } from "./FloatingPanelsQueryBridge";

export function useResetFloatingPanelLayout() {
  const resetLayout = useFloatingPanelsStore((s) => s.resetLayout);
  return useCallback(
    (projectId: string, panelId: string) => {
      resetLayout(projectId, panelId);
    },
    [resetLayout],
  );
}
