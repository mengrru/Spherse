import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useProjectCtx } from "../../context/project-context";
import { useApiClient } from "../../lib/use-connection";
import { usePointer } from "../../hooks/use-pointer";
import { useFloatingPanels } from "../../queries/floating-panels";
import { clampFloatingPanelRect, getDefaultFloatingPanelRect } from "./defaults";
import { FloatingPanelItem } from "./FloatingPanelItem";
import { useFloatingPanelsStore } from "./store";

function readViewportSize(): { width: number; height: number } {
  if (typeof window === "undefined") return { width: 1280, height: 800 };
  return { width: window.innerWidth, height: window.innerHeight };
}

export function FloatingPanelsManager() {
  const { projectId } = useProjectCtx();
  const client = useApiClient(projectId);
  const isCoarse = usePointer() === "coarse";
  const { data, isSuccess } = useFloatingPanels(projectId, client);
  const layouts = useFloatingPanelsStore((s) => (projectId ? s.layoutsByProject[projectId] : undefined));
  const zOrder = useFloatingPanelsStore((s) => (projectId ? s.zOrderByProject[projectId] : undefined));
  const setPosition = useFloatingPanelsStore((s) => s.setPosition);
  const setSize = useFloatingPanelsStore((s) => s.setSize);
  const resetLayout = useFloatingPanelsStore((s) => s.resetLayout);
  const bringToFront = useFloatingPanelsStore((s) => s.bringToFront);
  const prunePanels = useFloatingPanelsStore((s) => s.prunePanels);

  const [viewport, setViewport] = useState(readViewportSize);
  const [activeTouchPanelId, setActiveTouchPanelId] = useState<string | null>(null);

  useEffect(() => {
    const handleResize = () => setViewport(readViewportSize());
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  useEffect(() => {
    if (!projectId || !isSuccess || !data) return;
    prunePanels(
      projectId,
      data.panels.map((panel) => panel.id),
    );
  }, [projectId, isSuccess, data, prunePanels]);

  useEffect(() => {
    setActiveTouchPanelId(null);
  }, [projectId, isCoarse]);

  const deactivateTouch = useCallback(() => {
    setActiveTouchPanelId(null);
  }, []);

  if (!projectId || !data) return null;
  const visiblePanels = data.panels.filter((panel) => !panel.hidden);
  if (visiblePanels.length === 0) return null;

  return createPortal(
    <div
      data-floating-panels-root
      className="pointer-events-none fixed inset-0 z-[45] isolate"
    >
      {visiblePanels.map((panel, index) => {
        const stored = layouts?.[panel.id];
        const effectiveRect = stored
          ? clampFloatingPanelRect(stored.position, stored.size, viewport.width, viewport.height)
          : getDefaultFloatingPanelRect(index, viewport.width, viewport.height, {
              defaultSize: panel.defaultSize,
              defaultPosition: panel.defaultPosition,
            });
        const orderIndex = zOrder ? zOrder.indexOf(panel.id) : -1;
        const zIndex = orderIndex >= 0 ? orderIndex + 2 : 1;

        return (
          <FloatingPanelItem
            key={`${projectId}:${panel.id}`}
            projectId={projectId}
            client={client}
            panel={panel}
            rect={effectiveRect}
            viewportHeight={viewport.height}
            zIndex={zIndex}
            isCoarse={isCoarse}
            isActiveTouchPanel={activeTouchPanelId === panel.id}
            onActivateTouchPanel={() => setActiveTouchPanelId(panel.id)}
            onDeactivateTouchPanel={deactivateTouch}
            onFocusPanel={() => bringToFront(projectId, panel.id)}
            onPositionCommit={(pos, size) => setPosition(projectId, panel.id, pos, size)}
            onSizeCommit={(size, pos) => setSize(projectId, panel.id, size, pos)}
            onResetLayout={() => resetLayout(projectId, panel.id)}
          />
        );
      })}
    </div>,
    document.body,
  );
}
