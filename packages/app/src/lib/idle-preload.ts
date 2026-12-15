import { useEffect } from "react";

const FALLBACK_IDLE_DELAY_MS = 150;

export function scheduleIdlePreload(task: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(() => {
      task();
    });
    return () => {
      window.cancelIdleCallback?.(id);
    };
  }
  const timer = setTimeout(task, FALLBACK_IDLE_DELAY_MS);
  return () => {
    clearTimeout(timer);
  };
}

export function useIdlePreload(task: () => void): void {
  useEffect(() => scheduleIdlePreload(task), [task]);
}
