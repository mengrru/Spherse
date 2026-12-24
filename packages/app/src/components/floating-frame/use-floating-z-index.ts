import { useCallback, useEffect, useId, useSyncExternalStore } from "react";

let stackOrder: string[] = [];
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): readonly string[] {
  return stackOrder;
}

function registerFrame(id: string): void {
  if (stackOrder.includes(id)) return;
  stackOrder = [...stackOrder, id];
  notify();
}

function unregisterFrame(id: string): void {
  if (!stackOrder.includes(id)) return;
  stackOrder = stackOrder.filter((item) => item !== id);
  notify();
}

function bringFrameToFront(id: string): void {
  if (stackOrder[stackOrder.length - 1] === id) return;
  stackOrder = [...stackOrder.filter((item) => item !== id), id];
  notify();
}

export function useFloatingFrameZIndex(pinned: boolean): {
  zIndex: number;
  bringToFront: () => void;
} {
  const id = useId();
  const order = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    registerFrame(id);
    return () => unregisterFrame(id);
  }, [id]);

  const bringToFront = useCallback(() => {
    bringFrameToFront(id);
  }, [id]);

  const rawRank = order.indexOf(id);
  const rank = rawRank >= 0 ? rawRank : order.length;
  const zIndex = pinned ? Math.min(49, 46 + rank) : Math.min(39, 30 + rank);

  return { zIndex, bringToFront };
}
