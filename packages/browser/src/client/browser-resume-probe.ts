const DEFAULT_RESUME_DEBOUNCE_MS = 1_500;

export interface BrowserResumeProbeOptions {
  readonly onResume: () => void;
  readonly debounceMs?: number;
  readonly now?: () => number;
}

export function setupBrowserResumeProbe(options: BrowserResumeProbeOptions): () => void {
  const debounceMs = options.debounceMs ?? DEFAULT_RESUME_DEBOUNCE_MS;
  const now = options.now ?? (() => Date.now());
  let hasBeenHidden = false;
  let lastResumeAt = Number.NEGATIVE_INFINITY;

  const triggerResume = () => {
    const current = now();
    if (current - lastResumeAt < debounceMs) return;
    lastResumeAt = current;
    options.onResume();
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      hasBeenHidden = true;
      return;
    }
    if (document.visibilityState === "visible" && hasBeenHidden) {
      hasBeenHidden = false;
      triggerResume();
    }
  };

  const onPageHide = () => {
    hasBeenHidden = true;
    lastResumeAt = Number.NEGATIVE_INFINITY;
  };

  const onPageShow = (event: PageTransitionEvent) => {
    if (!event.persisted && !hasBeenHidden) return;
    hasBeenHidden = false;
    triggerResume();
  };

  const onOnline = () => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    triggerResume();
  };

  const hasDocument = typeof document !== "undefined" && typeof document.addEventListener === "function";
  const hasWindow = typeof window !== "undefined" && typeof window.addEventListener === "function";

  if (hasDocument) {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  if (hasWindow) {
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("online", onOnline);
  }

  return () => {
    if (hasDocument) {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    if (hasWindow) {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("online", onOnline);
    }
  };
}
