import { useCallback, useEffect, useId, useSyncExternalStore } from "react";

let stackOrder: string[] = [];
const listeners = new Set<() => void>();

let layerElement: HTMLDivElement | null = null;
let layerRefCount = 0;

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

function syncLayerZIndex(el: HTMLDivElement, pinned: boolean): void {
  el.style.zIndex = pinned ? "46" : "35";
}

function getFloatingFrameLayer(pinned: boolean): HTMLDivElement | null {
  if (typeof document === "undefined" || !document.body) return null;
  if (!layerElement || !layerElement.isConnected) {
    layerElement = document.createElement("div");
    layerElement.setAttribute("data-floating-frame-layer", "true");
    layerElement.className = "fixed inset-0 pointer-events-none isolate";
    document.body.appendChild(layerElement);
  }
  syncLayerZIndex(layerElement, pinned);
  return layerElement;
}

function retainFloatingFrameLayer(pinned: boolean): () => void {
  const el = getFloatingFrameLayer(pinned);
  if (!el) return () => {};
  layerRefCount += 1;
  return () => {
    layerRefCount = Math.max(0, layerRefCount - 1);
    if (layerRefCount === 0 && layerElement) {
      layerElement.remove();
      layerElement = null;
    }
  };
}

export function useFloatingFrameLayer(pinned: boolean): {
  container: HTMLDivElement | null;
  zIndex: number;
  bringToFront: () => void;
} {
  const id = useId();
  const order = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const container = getFloatingFrameLayer(pinned);

  useEffect(() => {
    registerFrame(id);
    const releaseLayer = retainFloatingFrameLayer(pinned);
    return () => {
      unregisterFrame(id);
      releaseLayer();
    };
  }, [id, pinned]);

  const bringToFront = useCallback(() => {
    bringFrameToFront(id);
  }, [id]);

  const rawRank = order.indexOf(id);
  const rank = rawRank >= 0 ? rawRank : order.length;

  return { container, zIndex: rank + 1, bringToFront };
}
