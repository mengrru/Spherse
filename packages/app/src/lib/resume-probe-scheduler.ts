export interface ResumeProbeScheduler {
  onVisibilityChange(visibility: "visible" | "hidden", now: number): boolean;
  onPageHide(): void;
  onPageShow(persisted: boolean, now: number): boolean;
  onPageShowPersisted(now: number): boolean;
  onOnline(now: number): boolean;
}

export interface CreateResumeProbeSchedulerOptions {
  hiddenThresholdMs: number;
  debounceMs: number;
}

export function createResumeProbeScheduler(
  options: CreateResumeProbeSchedulerOptions,
): ResumeProbeScheduler {
  let hiddenAt: number | null = null;
  let pageHidden = false;
  let lastProbeAt = -Infinity;

  function shouldProbe(now: number): boolean {
    if (now - lastProbeAt < options.debounceMs) return false;
    lastProbeAt = now;
    return true;
  }

  function onPageShow(persisted: boolean, now: number): boolean {
    if (persisted || pageHidden) {
      pageHidden = false;
      hiddenAt = null;
      return shouldProbe(now);
    }
    if (hiddenAt === null) return false;
    const hiddenFor = now - hiddenAt;
    hiddenAt = null;
    if (hiddenFor < options.hiddenThresholdMs) return false;
    return shouldProbe(now);
  }

  return {
    onVisibilityChange(visibility, now) {
      if (visibility === "hidden") {
        hiddenAt ??= now;
        return false;
      }
      if (pageHidden) {
        pageHidden = false;
        hiddenAt = null;
        return shouldProbe(now);
      }
      if (hiddenAt === null) return false;
      const hiddenFor = now - hiddenAt;
      hiddenAt = null;
      if (hiddenFor < options.hiddenThresholdMs) return false;
      return shouldProbe(now);
    },
    onPageHide() {
      pageHidden = true;
      lastProbeAt = -Infinity;
    },
    onPageShow,
    onPageShowPersisted(now) {
      return onPageShow(true, now);
    },
    onOnline(now) {
      if (pageHidden) return false;
      return shouldProbe(now);
    },
  };
}
