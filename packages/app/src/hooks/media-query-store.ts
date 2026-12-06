export interface MediaQueryStore<T> {
  getSnapshot(): T;
  subscribe(listener: () => void): () => void;
}

export function createMediaQueryStore<T>(
  query: string,
  mapMatches: (matches: boolean) => T,
  fallback: T,
): MediaQueryStore<T> {
  const listeners = new Set<() => void>();
  let mql: MediaQueryList | null = null;
  let boundMatchMedia: typeof window.matchMedia | null = null;

  const handleChange = () => {
    for (const listener of listeners) listener();
  };

  const unbind = () => {
    mql?.removeEventListener?.("change", handleChange);
    mql = null;
    boundMatchMedia = null;
  };

  const ensureBound = (): MediaQueryList | null => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      unbind();
      return null;
    }
    if (boundMatchMedia !== window.matchMedia || !mql) {
      unbind();
      boundMatchMedia = window.matchMedia;
      mql = window.matchMedia(query);
      if (listeners.size > 0) {
        mql.addEventListener?.("change", handleChange);
      }
    }
    return mql;
  };

  return {
    getSnapshot(): T {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
        return fallback;
      }
      if (listeners.size > 0) {
        const active = ensureBound();
        return active ? mapMatches(active.matches) : fallback;
      }
      return mapMatches(window.matchMedia(query).matches);
    },
    subscribe(listener: () => void): () => void {
      const wasEmpty = listeners.size === 0;
      listeners.add(listener);
      if (wasEmpty || (typeof window !== "undefined" && boundMatchMedia !== window.matchMedia)) {
        ensureBound();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) unbind();
      };
    },
  };
}
