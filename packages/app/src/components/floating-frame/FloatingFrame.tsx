import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { XIcon } from "lucide-react";
import { useI18n } from "@spherse/i18n/react";
import { useSidePanelStore } from "../../stores/side-panel-store";
import { useDrag } from "./use-drag";
import { useResize, type ResizeEdge } from "./use-resize";
import { FLOAT_MIN_WIDTH, FLOAT_MIN_HEIGHT } from "./defaults";
import { FloatingDragShield } from "./FloatingDragShield";
import { useFloatingFrameLayer } from "./use-floating-z-index";

const edges: Array<{ edge: ResizeEdge; className: string }> = [
  { edge: "n", className: "top-0 left-1.5 right-1.5 h-1.5 cursor-n-resize" },
  { edge: "s", className: "bottom-0 left-1.5 right-1.5 h-1.5 cursor-s-resize" },
  { edge: "w", className: "left-0 top-1.5 bottom-1.5 w-1.5 cursor-w-resize" },
  { edge: "e", className: "right-0 top-1.5 bottom-1.5 w-1.5 cursor-e-resize" },
  { edge: "nw", className: "top-0 left-0 w-1.5 h-1.5 cursor-nw-resize" },
  { edge: "ne", className: "top-0 right-0 w-1.5 h-1.5 cursor-ne-resize" },
  { edge: "sw", className: "bottom-0 left-0 w-1.5 h-1.5 cursor-sw-resize" },
  { edge: "se", className: "bottom-0 right-0 w-1.5 h-1.5 cursor-se-resize" },
];

interface FloatingFrameProps {
  hookPrefix: string;
  title: string;
  position: { x: number; y: number };
  size: { width: number; height: number };
  onPositionCommit?: (pos: { x: number; y: number }) => void;
  onSizeCommit?: (size: { width: number; height: number }, pos: { x: number; y: number }) => void;
  onClose: () => void;
  onExpand?: () => void;
  children: ReactNode;
}

const NOOP = () => {};

function clampRectToViewport(
  position: { x: number; y: number },
  size: { width: number; height: number },
): { position: { x: number; y: number }; size: { width: number; height: number } } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (vw <= 0 || vh <= 0) return { position, size };
  const width = Math.min(size.width, vw);
  const height = Math.min(size.height, vh);
  const x = Math.max(0, Math.min(position.x, Math.max(0, vw - width)));
  const y = Math.max(0, Math.min(position.y, Math.max(0, vh - height)));
  return { position: { x, y }, size: { width, height } };
}

export function FloatingFrame({
  hookPrefix,
  title,
  position: initialPosition,
  size: initialSize,
  onPositionCommit = NOOP,
  onSizeCommit = NOOP,
  onClose,
  onExpand,
  children,
}: FloatingFrameProps) {
  const { t } = useI18n();
  const pinned = useSidePanelStore((s) => s.pinned);
  const [position, setPosition] = useState(initialPosition);
  const [size, setSize] = useState(initialSize);
  const [interacting, setInteracting] = useState(false);
  const { container, zIndex, bringToFront } = useFloatingFrameLayer(pinned);

  const closeSelector = `[data-${hookPrefix}-float-close]`;
  const rootAttr = { [`data-${hookPrefix}-float-root`]: true };
  const titlebarAttr = { [`data-${hookPrefix}-float-titlebar`]: true };
  const closeAttr = { [`data-${hookPrefix}-float-close`]: true };

  useEffect(() => {
    const handleViewportResize = () => {
      setSize((prevSize) => {
        const clampedSize = {
          width: window.innerWidth > 0 ? Math.min(prevSize.width, window.innerWidth) : prevSize.width,
          height: window.innerHeight > 0 ? Math.min(prevSize.height, window.innerHeight) : prevSize.height,
        };
        setPosition((prevPos) => {
          const next = clampRectToViewport(prevPos, clampedSize).position;
          return next.x === prevPos.x && next.y === prevPos.y ? prevPos : next;
        });
        return clampedSize.width === prevSize.width && clampedSize.height === prevSize.height
          ? prevSize
          : clampedSize;
      });
    };
    window.addEventListener("resize", handleViewportResize);
    return () => window.removeEventListener("resize", handleViewportResize);
  }, []);

  const handleInteractionStart = useCallback(() => {
    bringToFront();
    setInteracting(true);
  }, [bringToFront]);

  const handleInteractionEnd = useCallback(() => {
    setInteracting(false);
  }, []);

  const drag = useDrag({
    position,
    onPositionChange: setPosition,
    onCommit: onPositionCommit,
    onStart: handleInteractionStart,
    onEnd: handleInteractionEnd,
    containerWidth: size.width,
    containerHeight: size.height,
    ignoreSelector: closeSelector,
  });

  const { createHandler } = useResize({
    size,
    position,
    onSizeChange: setSize,
    onPositionChange: setPosition,
    onCommit: onSizeCommit,
    onStart: handleInteractionStart,
    onEnd: handleInteractionEnd,
    minWidth: FLOAT_MIN_WIDTH,
    minHeight: FLOAT_MIN_HEIGHT,
    clampToViewport: true,
  });

  const frameNode = (
    <div
      {...rootAttr}
      onPointerDown={bringToFront}
      className="pointer-events-auto fixed flex flex-col overflow-hidden rounded-lg border border-border bg-background shadow-lg"
      style={{ left: position.x, top: position.y, width: size.width, height: size.height, zIndex }}
    >
      <div
        {...titlebarAttr}
        className="flex items-center gap-2 border-b border-border bg-muted/30 px-3 py-1.5 cursor-move select-none"
        onPointerDown={drag.onPointerDown}
        onDoubleClick={onExpand}
      >
        <span className="text-xs font-medium truncate">{title}</span>
        <div className="ms-auto" onDoubleClick={(e) => e.stopPropagation()}>
          <button
            {...closeAttr}
            onClick={onClose}
            className="inline-flex h-5 w-5 items-center justify-center rounded-sm hover:bg-muted-foreground/10"
            aria-label={t("common.close")}
          >
            <XIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      <div className="flex-1 overflow-hidden">
        {children}
      </div>
      {edges.map(({ edge, className }) => (
        <div
          key={edge}
          className={`absolute ${className}`}
          onPointerDown={createHandler(edge)}
        />
      ))}
    </div>
  );

  return (
    <>
      {container ? createPortal(frameNode, container) : frameNode}
      <FloatingDragShield active={interacting} />
    </>
  );
}
