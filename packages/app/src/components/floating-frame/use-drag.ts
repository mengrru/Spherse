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
      if (dragRef.current) return;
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
      let captured = false;
      try {
        target.setPointerCapture(e.pointerId);
        captured = true;
      } catch (err) {
        console.warn("setPointerCapture failed — falling back to window pointer listeners", err);
      }
      const listenerTarget: EventTarget = captured ? target : window;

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
        if (ev.pointerId !== dragRef.current.pointerId) return;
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
        listenerTarget.removeEventListener("pointermove", handlePointerMove);
        listenerTarget.removeEventListener("pointerup", handlePointerUp);
        listenerTarget.removeEventListener("pointercancel", handlePointerCancel);
        if (captured) {
          target.removeEventListener("lostpointercapture", handleLostCapture);
        }
        onEnd?.();
      };

      const handlePointerUp = (ev: Event) => {
        if (!dragRef.current || !(ev instanceof PointerEvent)) return;
        if (ev.pointerId !== dragRef.current.pointerId) return;
        const next = computePos(ev) ?? { x: dragRef.current.lastX, y: dragRef.current.lastY };
        const id = dragRef.current.pointerId;
        cleanup();
        if (captured) {
          try {
            target.releasePointerCapture(id);
          } catch {
            // pointer not captured or already released
          }
        }
        onCommit(next);
      };

      const handlePointerCancel = (ev: Event) => {
        if (!dragRef.current) return;
        if (ev instanceof PointerEvent && ev.pointerId !== dragRef.current.pointerId) return;
        const { lastX, lastY, pointerId } = dragRef.current;
        cleanup();
        if (captured) {
          try {
            target.releasePointerCapture(pointerId);
          } catch {
            // pointer not captured or already released
          }
        }
        onCommit({ x: lastX, y: lastY });
      };

      const handleLostCapture = (ev: Event) => {
        if (!dragRef.current) return;
        if (ev instanceof PointerEvent && ev.pointerId !== dragRef.current.pointerId) return;
        const { lastX, lastY } = dragRef.current;
        cleanup();
        onCommit({ x: lastX, y: lastY });
      };

      listenerTarget.addEventListener("pointermove", handlePointerMove);
      listenerTarget.addEventListener("pointerup", handlePointerUp);
      listenerTarget.addEventListener("pointercancel", handlePointerCancel);
      if (captured) {
        target.addEventListener("lostpointercapture", handleLostCapture);
      }
      cleanupRef.current = cleanup;
    },
    [position.x, position.y, containerWidth, containerHeight, onPositionChange, onCommit, ignoreSelector, onStart, onEnd],
  );

  return { onPointerDown: handlePointerDown };
}
