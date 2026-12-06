import { vi } from "vitest";

export interface MatchMediaController {
  setMatches(query: string, matches: boolean): void;
  setViewport(viewport: "wide" | "narrow"): void;
  setPointer(pointer: "fine" | "coarse"): void;
  listenerCount(query?: string): number;
  restore(): void;
}

const NARROW_QUERY = "(max-width: 767px)";
const COARSE_QUERY = "(pointer: coarse)";

export function stubMatchMedia(initial: Record<string, boolean> = {}): MatchMediaController {
  const original = window.matchMedia;
  const state = new Map<string, boolean>(Object.entries(initial));
  const listenersByQuery = new Map<string, Set<() => void>>();

  const getOrCreateListeners = (query: string) => {
    let set = listenersByQuery.get(query);
    if (!set) {
      set = new Set();
      listenersByQuery.set(query, set);
    }
    return set;
  };

  const mock = vi.fn((query: string): MediaQueryList => {
    const listeners = getOrCreateListeners(query);
    return {
      get matches() {
        return state.get(query) ?? false;
      },
      media: query,
      onchange: null,
      addListener: (listener: () => void) => {
        listeners.add(listener);
      },
      removeListener: (listener: () => void) => {
        listeners.delete(listener);
      },
      addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
        if (typeof listener === "function") listeners.add(listener as () => void);
      },
      removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
        if (typeof listener === "function") listeners.delete(listener as () => void);
      },
      dispatchEvent: () => false,
    } as unknown as MediaQueryList;
  });

  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: mock,
  });

  const setMatches = (query: string, matches: boolean) => {
    state.set(query, matches);
    for (const listener of getOrCreateListeners(query)) {
      listener();
    }
  };

  return {
    setMatches,
    setViewport(viewport) {
      setMatches(NARROW_QUERY, viewport === "narrow");
    },
    setPointer(pointer) {
      setMatches(COARSE_QUERY, pointer === "coarse");
    },
    listenerCount(query?: string) {
      if (query !== undefined) return listenersByQuery.get(query)?.size ?? 0;
      let total = 0;
      for (const set of listenersByQuery.values()) total += set.size;
      return total;
    },
    restore() {
      Object.defineProperty(window, "matchMedia", {
        writable: true,
        configurable: true,
        value: original,
      });
    },
  };
}
