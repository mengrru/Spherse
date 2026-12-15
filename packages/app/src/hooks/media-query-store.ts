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
  let resumeListenersBound = false;

  const handleChange = () => {
    for (const listener of listeners) listener();
  };

  const handleResume = () => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    if (listeners.size === 0) return;
    const fresh = window.matchMedia(query);
    if (boundMatchMedia !== window.matchMedia || !mql || fresh.matches !== mql.matches) {
      mql?.removeEventListener?.("change", handleChange);
      boundMatchMedia = window.matchMedia;
      mql = fresh;
      mql.addEventListener?.("change", handleChange);
    }
    handleChange();
  };

  const handleVisibilityChange = () => {
    if (typeof document !== "undefined" && document.visibilityState === "visible") {
      handleResume();
    }
  };

  const bindResumeListeners = () => {
    if (resumeListenersBound) return;
    resumeListenersBound = true;
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("pageshow", handleResume);
    }
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
  };

  const unbindResumeListeners = () => {
    if (!resumeListenersBound) return;
    resumeListenersBound = false;
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("pageshow", handleResume);
    }
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    }
  };

  const unbind = () => {
    mql?.removeEventListener?.("change", handleChange);
    mql = null;
    boundMatchMedia = null;
    unbindResumeListeners();
  };

  const ensureBound = (): MediaQueryList | null => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      unbind();
      return null;
    }
    if (boundMatchMedia !== window.matchMedia || !mql) {
      mql?.removeEventListener?.("change", handleChange);
      boundMatchMedia = window.matchMedia;
      mql = window.matchMedia(query);
      if (listeners.size > 0) {
        mql.addEventListener?.("change", handleChange);
      }
    }
    if (listeners.size > 0) {
      bindResumeListeners();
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
