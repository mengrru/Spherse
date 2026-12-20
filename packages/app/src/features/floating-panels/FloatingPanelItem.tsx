import { useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EyeOffIcon, GripHorizontalIcon, RotateCcwIcon, RotateCwIcon } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@spherse/i18n/react";
import type { FloatingPanelConfig } from "../../lib/types";
import type { ApiClient } from "../../lib/api";
import { SandboxedHtmlFrame } from "../../components/SandboxedHtmlFrame";
import { useDrag } from "../../components/floating-frame/use-drag";
import { useResize, type ResizeEdge } from "../../components/floating-frame/use-resize";
import { Button } from "../../components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "../../components/ui/context-menu";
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
  if (panel.name?.trim()) return panel.name.trim();
  return panel.path.split("/").pop() ?? panel.path;
}

interface FloatingPanelItemProps {
  projectId: string;
  client: ApiClient | null;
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
  client,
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
    client,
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
      setDraftRect((prev) => ({
        position: pos,
        size: prev?.size ?? rect.size,
      }));
    },
    onCommit: (pos) => {
      onPositionCommit(pos, activeRect.size);
    },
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
      setDraftRect((prev) => ({
        position: prev?.position ?? rect.position,
        size,
      }));
    },
    onPositionChange: (pos) => {
      setDraftRect((prev) => ({
        position: pos,
        size: prev?.size ?? rect.size,
      }));
    },
    onCommit: (size, pos) => {
      onSizeCommit(size, pos);
    },
  });

  const handleHide = useCallback(async () => {
    if (!client || hiding) return;
    setHiding(true);
    try {
      await updateFloatingPanelSetting(projectId, client, panel.id, { hidden: true });
    } catch (err) {
      toast.error(t("floating-panel.hideFailed", { message: (err as Error).message }));
    } finally {
      setHiding(false);
    }
  }, [client, hiding, projectId, panel.id, t]);

  const edges = isCoarse ? COARSE_RESIZE_EDGES : FINE_RESIZE_EDGES;
  const toolbarPlacementClass =
    placement === "top"
      ? "bottom-full pb-0.5"
      : placement === "bottom"
        ? "top-full pt-0.5"
        : "top-1 inset-x-1";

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
          <div
            data-floating-panel-toolbar-wrap
            data-placement={placement}
            className={cn(
              "absolute inset-x-0 z-20 flex items-center",
              toolbarPlacementClass,
            )}
          >
            <ContextMenu onOpenChange={setContextMenuOpen}>
              <ContextMenuTrigger
                render={
                  <div
                    data-floating-panel-titlebar
                    className="flex h-7 w-full cursor-move touch-none select-none items-center gap-1.5 rounded-md border border-border/80 bg-popover/95 px-2 text-popover-foreground shadow-sm backdrop-blur-sm"
                    onPointerDown={drag.onPointerDown}
                  />
                }
              >
                <GripHorizontalIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-start text-xs font-medium">
                  {label}
                </span>
                <div className="ms-auto flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    data-floating-panel-action
                    className="inline-flex size-5 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                    aria-label={t("floating-panel.refresh")}
                    title={t("floating-panel.refresh")}
                    onClick={refresh}
                  >
                    <RotateCwIcon className="size-3" />
                  </button>
                  <button
                    type="button"
                    data-floating-panel-action
                    disabled={hiding}
                    className="inline-flex size-5 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:opacity-50"
                    aria-label={t("floating-panel.hide")}
                    title={t("floating-panel.hide")}
                    onClick={() => void handleHide()}
                  >
                    <EyeOffIcon className="size-3" />
                  </button>
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent>
                <ContextMenuItem onClick={refresh}>
                  <RotateCwIcon />
                  {t("floating-panel.refresh")}
                </ContextMenuItem>
                <ContextMenuItem onClick={onResetLayout}>
                  <RotateCcwIcon />
                  {t("floating-panel.resetPosition")}
                </ContextMenuItem>
                <ContextMenuItem disabled={hiding} onClick={() => void handleHide()}>
                  <EyeOffIcon />
                  {t("floating-panel.hide")}
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          </div>
        )}

        <div className="relative h-full w-full overflow-hidden rounded-md">
          {loadError ? (
            <div
              data-floating-panel-error
              className="flex h-full w-full flex-col items-center justify-center gap-2 rounded-md border border-border bg-background/95 p-3 text-center text-xs text-muted-foreground shadow-sm"
            >
              <p className="font-medium text-foreground">{t("floating-panel.loadFailed")}</p>
              <p className="max-w-full truncate text-2xs">{panel.path}</p>
              <div className="flex items-center gap-1.5">
                <Button type="button" size="xs" variant="outline" onClick={refresh}>
                  {t("floating-panel.retry")}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={hiding}
                  onClick={() => void handleHide()}
                >
                  {t("floating-panel.hide")}
                </Button>
              </div>
            </div>
          ) : readyToRenderFrame ? (
            <SandboxedHtmlFrame
              projectId={projectId}
              filePath={panel.path}
              container="floating-panel"
              reloadKey={reloadKey}
              className="h-full w-full border-0 bg-transparent"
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
