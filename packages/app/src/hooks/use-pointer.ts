import { useSyncExternalStore } from "react";
import { createMediaQueryStore } from "./media-query-store";

export type Pointer = "fine" | "coarse";

const store = createMediaQueryStore<Pointer>(
  "(pointer: coarse)",
  (matches) => (matches ? "coarse" : "fine"),
  "fine",
);

export function getPointer(): Pointer {
  return store.getSnapshot();
}

export function subscribePointer(listener: () => void): () => void {
  return store.subscribe(listener);
}

export function usePointer(): Pointer {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, () => "fine");
}
