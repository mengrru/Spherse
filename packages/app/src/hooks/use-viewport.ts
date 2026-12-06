import { useSyncExternalStore } from "react";
import { createMediaQueryStore } from "./media-query-store";

export type Viewport = "wide" | "narrow";

export const VIEWPORT_NARROW_BREAKPOINT = 768;

const store = createMediaQueryStore<Viewport>(
  `(max-width: ${VIEWPORT_NARROW_BREAKPOINT - 1}px)`,
  (matches) => (matches ? "narrow" : "wide"),
  "wide",
);

export function getViewport(): Viewport {
  return store.getSnapshot();
}

export function subscribeViewport(listener: () => void): () => void {
  return store.subscribe(listener);
}

export function useViewport(): Viewport {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, () => "wide");
}
