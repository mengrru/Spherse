import { useCallback, useEffect, useRef } from "react";

interface Size {
  width: number;
  height: number;
}

interface Position {
  x: number;
  y: number;
}

export type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

interface UseResizeOptions {
  size: Size;
  position: Position;
  onSizeChange: (size: Size) => void;
  onPositionChange: (pos: Position) => void;
  onCommit: (size: Size, pos: Position) => void;
  minWidth: number;
  minHeight: number;
  clampToViewport?: boolean;
  onStart?: () => void;
  onEnd?: () => void;
}

export function useResize({
  size,
  position,
  onSizeChange,
  onPositionChange,
  onCommit,
  minWidth,
  minHeight,
  clampToViewport = false,
  onStart,
  onEnd,
}: UseResizeOptions) {
  const resizeRef = useRef<{
    startX: number;
    startY: number;
    startW: number;
    startH: number;
    startPosX: number;
    startPosY: number;
    edge: ResizeEdge;
    pointerId: number;
    lastW: number;
    lastH: number;
    lastX: number;
    lastY: number;
  } | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  const createHandler = useCallback(
    (edge: ResizeEdge) => (e: React.PointerEvent) => {
      if (resizeRef.current) return;
      if (e.pointerType === "mouse" && e.button !== 0) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      resizeRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        startW: size.width,
        startH: size.height,
        startPosX: position.x,
        startPosY: position.y,
        edge,
        pointerId: e.pointerId,
        lastW: size.width,
        lastH: size.height,
        lastX: position.x,
        lastY: position.y,
      };
      onStart?.();

      const target = e.currentTarget;
      let captured = false;
      try {
        target.setPointerCapture(e.pointerId);
        captured = true;
      } catch (err) {
        console.warn("setPointerCapture failed — falling back to window pointer listeners", err);
      }
      const listenerTarget: EventTarget = captured ? target : window;

      const computeRect = (ev: PointerEvent) => {
        if (!resizeRef.current) return null;
        const dx = ev.clientX - resizeRef.current.startX;
        const dy = ev.clientY - resizeRef.current.startY;
        const { startW, startH, startPosX, startPosY, edge: activeEdge } = resizeRef.current;

        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const effectiveMinW = clampToViewport ? Math.min(minWidth, vw) : minWidth;
        const effectiveMinH = clampToViewport ? Math.min(minHeight, vh) : minHeight;

        let newW = startW;
        let newH = startH;
        let newX = startPosX;
        let newY = startPosY;

        if (activeEdge.includes("e")) {
          const maxW = clampToViewport ? Math.max(effectiveMinW, vw - startPosX) : Number.POSITIVE_INFINITY;
          newW = Math.min(maxW, Math.max(effectiveMinW, startW + dx));
        }
        if (activeEdge.includes("w")) {
          const maxW = clampToViewport ? Math.max(effectiveMinW, startPosX + startW) : Number.POSITIVE_INFINITY;
          newW = Math.min(maxW, Math.max(effectiveMinW, startW - dx));
          newX = startPosX + (startW - newW);
        }
        if (activeEdge.includes("s")) {
          const maxH = clampToViewport ? Math.max(effectiveMinH, vh - startPosY) : Number.POSITIVE_INFINITY;
          newH = Math.min(maxH, Math.max(effectiveMinH, startH + dy));
        }
        if (activeEdge.includes("n")) {
          const maxH = clampToViewport ? Math.max(effectiveMinH, startPosY + startH) : Number.POSITIVE_INFINITY;
          newH = Math.min(maxH, Math.max(effectiveMinH, startH - dy));
          newY = startPosY + (startH - newH);
        }

        return { width: newW, height: newH, x: newX, y: newY };
      };

      const handlePointerMove = (ev: Event) => {
        if (!resizeRef.current || !(ev instanceof PointerEvent)) return;
        if (ev.pointerId !== resizeRef.current.pointerId) return;
        const rect = computeRect(ev);
        if (!rect) return;
        resizeRef.current.lastW = rect.width;
        resizeRef.current.lastH = rect.height;
        resizeRef.current.lastX = rect.x;
        resizeRef.current.lastY = rect.y;

        onSizeChange({ width: rect.width, height: rect.height });
        onPositionChange({ x: rect.x, y: rect.y });
      };

      let ended = false;
      const cleanup = () => {
        if (ended) return;
        ended = true;
        resizeRef.current = null;
        cleanupRef.current = null;
        listenerTarget.removeEventListener("pointermove", handlePointerMove);
        listenerTarget.removeEventListener("pointerup", handlePointerUp);
        listenerTarget.removeEventListener("pointercancel", handlePointerCancel);
        if (captured) {
          target.removeEventListener("lostpointercapture", handleLostCapture);
        }
        onEnd?.();
      };

      const handlePointerUp = (ev: Event) => {
        if (!resizeRef.current || !(ev instanceof PointerEvent)) return;
        if (ev.pointerId !== resizeRef.current.pointerId) return;
        const rect = computeRect(ev) ?? {
          width: resizeRef.current.lastW,
          height: resizeRef.current.lastH,
          x: resizeRef.current.lastX,
          y: resizeRef.current.lastY,
        };
        const id = resizeRef.current.pointerId;
        cleanup();
        if (captured) {
          try {
            target.releasePointerCapture(id);
          } catch {
            // pointer not captured or already released
          }
        }
        onCommit({ width: rect.width, height: rect.height }, { x: rect.x, y: rect.y });
      };

      const handlePointerCancel = (ev: Event) => {
        if (!resizeRef.current) return;
        if (ev instanceof PointerEvent && ev.pointerId !== resizeRef.current.pointerId) return;
        const { lastW, lastH, lastX, lastY, pointerId } = resizeRef.current;
        cleanup();
        if (captured) {
          try {
            target.releasePointerCapture(pointerId);
          } catch {
            // pointer not captured or already released
          }
        }
        onCommit({ width: lastW, height: lastH }, { x: lastX, y: lastY });
      };

      const handleLostCapture = (ev: Event) => {
        if (!resizeRef.current) return;
        if (ev instanceof PointerEvent && ev.pointerId !== resizeRef.current.pointerId) return;
        const { lastW, lastH, lastX, lastY } = resizeRef.current;
        cleanup();
        onCommit({ width: lastW, height: lastH }, { x: lastX, y: lastY });
      };

      listenerTarget.addEventListener("pointermove", handlePointerMove);
      listenerTarget.addEventListener("pointerup", handlePointerUp);
      listenerTarget.addEventListener("pointercancel", handlePointerCancel);
      if (captured) {
        target.addEventListener("lostpointercapture", handleLostCapture);
      }
      cleanupRef.current = cleanup;
    },
    [
      size.width,
      size.height,
      position.x,
      position.y,
      minWidth,
      minHeight,
      clampToViewport,
      onSizeChange,
      onPositionChange,
      onCommit,
      onStart,
      onEnd,
    ],
  );

  return { createHandler };
}
