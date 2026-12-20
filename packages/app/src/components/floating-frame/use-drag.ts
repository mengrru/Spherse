import { useCallback, useEffect, useRef } from "react";

interface Position {
  x: number;
  y: number;
}

interface UseDragOptions {
  position: Position;
  onPositionChange: (pos: Position) => void;
  onCommit: (pos: Position) => void;
  containerWidth: number;
  containerHeight: number;
  ignoreSelector?: string;
  onStart?: () => void;
  onEnd?: () => void;
}

export function useDrag({
  position,
  onPositionChange,
  onCommit,
  containerWidth,
  containerHeight,
  ignoreSelector,
  onStart,
  onEnd,
}: UseDragOptions) {
  const dragRef = useRef<{
    startX: number;
    startY: number;
    startPosX: number;
    startPosY: number;
    pointerId: number;
    lastX: number;
    lastY: number;
  } | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) {
        return;
      }
      if (ignoreSelector && e.target instanceof Element && e.target.closest(ignoreSelector)) {
        return;
      }

      e.preventDefault();
      dragRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        startPosX: position.x,
        startPosY: position.y,
        pointerId: e.pointerId,
        lastX: position.x,
        lastY: position.y,
      };
      onStart?.();

      const target = e.currentTarget;
      try {
        target.setPointerCapture(e.pointerId);
      } catch (err) {
        console.warn("setPointerCapture failed — drag may freeze outside window bounds", err);
      }

      const maxX = Math.max(0, window.innerWidth - containerWidth);
      const maxY = Math.max(0, window.innerHeight - containerHeight);

      const computePos = (ev: PointerEvent) => {
        if (!dragRef.current) return null;
        const dx = ev.clientX - dragRef.current.startX;
        const dy = ev.clientY - dragRef.current.startY;
        const newX = Math.max(0, Math.min(dragRef.current.startPosX + dx, maxX));
        const newY = Math.max(0, Math.min(dragRef.current.startPosY + dy, maxY));
        return { x: newX, y: newY };
      };

      const handlePointerMove = (ev: Event) => {
        if (!dragRef.current || !(ev instanceof PointerEvent)) return;
        const next = computePos(ev);
        if (!next) return;
        dragRef.current.lastX = next.x;
        dragRef.current.lastY = next.y;
        onPositionChange(next);
      };

      let ended = false;
      const cleanup = () => {
        if (ended) return;
        ended = true;
        dragRef.current = null;
        cleanupRef.current = null;
        target.removeEventListener("pointermove", handlePointerMove);
        target.removeEventListener("pointerup", handlePointerUp);
        target.removeEventListener("pointercancel", handlePointerCancel);
        onEnd?.();
      };

      const handlePointerUp = (ev: Event) => {
        if (!dragRef.current || !(ev instanceof PointerEvent)) return;
        const next = computePos(ev) ?? { x: dragRef.current.lastX, y: dragRef.current.lastY };
        const id = dragRef.current.pointerId;
        cleanup();
        try {
          target.releasePointerCapture(id);
        } catch {
          // pointer not captured or already released
        }
        onCommit(next);
      };

      const handlePointerCancel = () => {
        if (!dragRef.current) return;
        const { lastX, lastY, pointerId } = dragRef.current;
        cleanup();
        try {
          target.releasePointerCapture(pointerId);
        } catch {
          // pointer not captured or already released
        }
        onCommit({ x: lastX, y: lastY });
      };

      target.addEventListener("pointermove", handlePointerMove);
      target.addEventListener("pointerup", handlePointerUp);
      target.addEventListener("pointercancel", handlePointerCancel);
      cleanupRef.current = cleanup;
    },
    [position.x, position.y, containerWidth, containerHeight, onPositionChange, onCommit, ignoreSelector, onStart, onEnd],
  );

  return { onPointerDown: handlePointerDown };
}
