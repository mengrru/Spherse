import { useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { useI18n } from "@spherse/i18n/react";
import type { FloatingPanelConfig } from "../../lib/types";
import type { ProjectRpcClient } from "../../lib/rpc/typed";
import { SandboxedHtmlFrame } from "../../components/SandboxedHtmlFrame";
import { useDrag } from "../../components/floating-frame/use-drag";
import { useResize, type ResizeEdge } from "../../components/floating-frame/use-resize";
import { updateFloatingPanelSetting } from "../../queries/floating-panels";
import { cn } from "../../lib/utils";
import {
  MIN_PANEL_HEIGHT,
  MIN_PANEL_WIDTH,
  resolveToolbarPlacement,
  type FloatingPanelPosition,
  type FloatingPanelRect,
  type FloatingPanelSize,
  type ToolbarPlacement,
} from "./defaults";
import { FloatingPanelErrorCard } from "./FloatingPanelErrorCard";
import { FloatingPanelToolbar } from "./FloatingPanelToolbar";
import { usePanelChrome } from "./use-panel-chrome";
import { usePanelReload } from "./use-panel-reload";

const FINE_RESIZE_EDGES: Array<{ edge: ResizeEdge; className: string }> = [
  { edge: "n", className: "top-0 left-1.5 right-1.5 h-1.5 cursor-n-resize" },
  { edge: "s", className: "bottom-0 left-1.5 right-1.5 h-1.5 cursor-s-resize" },
  { edge: "w", className: "left-0 top-1.5 bottom-1.5 w-1.5 cursor-w-resize" },
  { edge: "e", className: "right-0 top-1.5 bottom-1.5 w-1.5 cursor-e-resize" },
  { edge: "nw", className: "top-0 left-0 w-2 h-2 cursor-nw-resize" },
  { edge: "ne", className: "top-0 right-0 w-2 h-2 cursor-ne-resize" },
  { edge: "sw", className: "bottom-0 left-0 w-2 h-2 cursor-sw-resize" },
  { edge: "se", className: "bottom-0 right-0 w-2 h-2 cursor-se-resize" },
];

const COARSE_RESIZE_EDGES: Array<{ edge: ResizeEdge; className: string }> = [
  { edge: "n", className: "-top-1.5 left-3 right-3 h-3 cursor-n-resize" },
  { edge: "s", className: "-bottom-1.5 left-3 right-3 h-3 cursor-s-resize" },
  { edge: "w", className: "-left-1.5 top-3 bottom-3 w-3 cursor-w-resize" },
  { edge: "e", className: "-right-1.5 top-3 bottom-3 w-3 cursor-e-resize" },
  { edge: "nw", className: "-top-1.5 -left-1.5 w-4 h-4 cursor-nw-resize" },
  { edge: "ne", className: "-top-1.5 -right-1.5 w-4 h-4 cursor-ne-resize" },
  { edge: "sw", className: "-bottom-1.5 -left-1.5 w-4 h-4 cursor-sw-resize" },
  { edge: "se", className: "-bottom-1.5 -right-1.5 w-4 h-4 cursor-se-resize" },
];

function displayNameOf(panel: FloatingPanelConfig): string {
  return panel.name?.trim() || panel.path.split("/").pop() || panel.path;
}

interface FloatingPanelItemProps {
  projectId: string;
  rpc: ProjectRpcClient | null;
  panel: FloatingPanelConfig;
  rect: FloatingPanelRect;
  viewportHeight: number;
  zIndex: number;
  isCoarse: boolean;
  isActiveTouchPanel: boolean;
  onActivateTouchPanel: () => void;
  onDeactivateTouchPanel: () => void;
  onFocusPanel: () => void;
  onPositionCommit: (pos: FloatingPanelPosition, size: FloatingPanelSize) => void;
  onSizeCommit: (size: FloatingPanelSize, pos: FloatingPanelPosition) => void;
  onResetLayout: () => void;
}

export function FloatingPanelItem({
  projectId,
  rpc,
  panel,
  rect,
  viewportHeight,
  zIndex,
  isCoarse,
  isActiveTouchPanel,
  onActivateTouchPanel,
  onDeactivateTouchPanel,
  onFocusPanel,
  onPositionCommit,
  onSizeCommit,
  onResetLayout,
}: FloatingPanelItemProps) {
  const { t } = useI18n();
  const panelRootRef = useRef<HTMLDivElement | null>(null);
  const [draftRect, setDraftRect] = useState<FloatingPanelRect | null>(null);
  const [interacting, setInteracting] = useState(false);
  const [frozenPlacement, setFrozenPlacement] = useState<ToolbarPlacement | null>(null);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [hiding, setHiding] = useState(false);

  const label = displayNameOf(panel);
  const activeRect = draftRect ?? rect;
  const { reloadKey, loadError, readyToRenderFrame, refresh, markLoadError } = usePanelReload(
    projectId,
    rpc,
    panel.path,
  );

  const chrome = usePanelChrome({
    isCoarse,
    isActiveTouchPanel,
    onActivateTouchPanel,
    onDeactivateTouchPanel,
    onFocusPanel,
    interacting,
    contextMenuOpen,
    forceChrome: loadError,
    panelRootRef,
  });

  const placement =
    frozenPlacement ?? resolveToolbarPlacement(activeRect.position.y, activeRect.size.height, viewportHeight);

  const handleInteractionStart = useCallback(() => {
    onFocusPanel();
    setInteracting(true);
    setFrozenPlacement(
      resolveToolbarPlacement(activeRect.position.y, activeRect.size.height, viewportHeight),
    );
  }, [onFocusPanel, activeRect.position.y, activeRect.size.height, viewportHeight]);

  const handleInteractionEnd = useCallback(() => {
    setInteracting(false);
    setFrozenPlacement(null);
    setDraftRect(null);
  }, []);

  const drag = useDrag({
    position: activeRect.position,
    containerWidth: activeRect.size.width,
    containerHeight: activeRect.size.height,
    ignoreSelector: "[data-floating-panel-action]",
    onStart: handleInteractionStart,
    onEnd: handleInteractionEnd,
    onPositionChange: (pos) => {
      setDraftRect((prev) => ({ position: pos, size: prev?.size ?? rect.size }));
    },
    onCommit: (pos) => onPositionCommit(pos, activeRect.size),
  });

  const resize = useResize({
    size: activeRect.size,
    position: activeRect.position,
    minWidth: MIN_PANEL_WIDTH,
    minHeight: MIN_PANEL_HEIGHT,
    clampToViewport: true,
    onStart: handleInteractionStart,
    onEnd: handleInteractionEnd,
    onSizeChange: (size) => {
      setDraftRect((prev) => ({ position: prev?.position ?? rect.position, size }));
    },
    onPositionChange: (pos) => {
      setDraftRect((prev) => ({ position: pos, size: prev?.size ?? rect.size }));
    },
    onCommit: onSizeCommit,
  });

  const handleHide = useCallback(async () => {
    if (!rpc || hiding) return;
    setHiding(true);
    try {
      await updateFloatingPanelSetting(projectId, rpc, panel.id, { hidden: true });
    } catch (err) {
      toast.error(t("floating-panel.hideFailed", { message: (err as Error).message }));
    } finally {
      setHiding(false);
    }
  }, [rpc, hiding, projectId, panel.id, t]);

  const edges = isCoarse ? COARSE_RESIZE_EDGES : FINE_RESIZE_EDGES;

  return (
    <>
      <div
        ref={panelRootRef}
        data-floating-panel-root
        data-floating-panel-id={panel.id}
        data-chrome-visible={chrome.chromeVisible ? "true" : "false"}
        className={cn(
          "pointer-events-auto absolute transition-shadow duration-150",
          chrome.chromeVisible && "rounded-md ring-1 ring-border/80 shadow-md",
        )}
        style={{
          left: activeRect.position.x,
          top: activeRect.position.y,
          width: activeRect.size.width,
          height: activeRect.size.height,
          zIndex,
        }}
        onPointerEnter={chrome.handlePointerEnter}
        onPointerLeave={chrome.handlePointerLeave}
        onFocus={chrome.handleFocus}
        onBlur={chrome.handleBlur}
      >
        {chrome.chromeVisible && (
          <FloatingPanelToolbar
            label={label}
            placement={placement}
            hiding={hiding}
            onPointerDown={drag.onPointerDown}
            onContextMenuOpenChange={setContextMenuOpen}
            onRefresh={refresh}
            onResetLayout={onResetLayout}
            onHide={() => void handleHide()}
          />
        )}

        <div className="relative h-full w-full overflow-hidden rounded-md">
          {loadError ? (
            <FloatingPanelErrorCard
              path={panel.path}
              hiding={hiding}
              onRetry={refresh}
              onHide={() => void handleHide()}
            />
          ) : readyToRenderFrame ? (
            <SandboxedHtmlFrame
              projectId={projectId}
              filePath={panel.path}
              container="floating-panel"
              reloadKey={reloadKey}
              className="h-full w-full border-0 bg-transparent"
              style={{ colorScheme: "light" }}
              title={label || t("floating-panel.title")}
              onError={markLoadError}
            />
          ) : null}

          {chrome.showTapShield && (
            <button
              type="button"
              data-floating-panel-tap-shield
              aria-label={t("floating-panel.activateLabel", { name: label })}
              className="absolute inset-0 z-10 cursor-pointer border-0 bg-transparent p-0"
              onClick={chrome.handleTapShieldClick}
            />
          )}
        </div>

        {chrome.chromeVisible &&
          edges.map(({ edge, className }) => (
            <div
              key={edge}
              data-floating-panel-resize={edge}
              className={cn("absolute z-10 touch-none", className)}
              onPointerDown={resize.createHandler(edge)}
            />
          ))}
      </div>

      {interacting &&
        createPortal(
          <div
            data-floating-panel-drag-shield
            className="fixed inset-0 z-[90] cursor-grabbing select-none"
          />,
          document.body,
        )}
    </>
  );
}
