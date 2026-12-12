import { useBusStore } from "../stores/bus-store";
import { useChatSessionStore } from "../features/chat/runtime/session-store";
import { createResumeProbeScheduler } from "./resume-probe-scheduler";

const RESUME_PROBE_THRESHOLD_MS = 30_000;
const RESUME_PROBE_DEBOUNCE_MS = 10_000;

export function setupWebResumeProbe(): () => void {
  const scheduler = createResumeProbeScheduler({
    hiddenThresholdMs: RESUME_PROBE_THRESHOLD_MS,
    debounceMs: RESUME_PROBE_DEBOUNCE_MS,
  });

  const probe = () => {
    useBusStore.getState().resumeProbe();
    useChatSessionStore.getState().resumeProbeAll();
  };

  const onVisibility = () => {
    if (document.visibilityState === "hidden") {
      scheduler.onVisibilityChange("hidden", Date.now());
    } else if (
      document.visibilityState === "visible" &&
      scheduler.onVisibilityChange("visible", Date.now())
    ) {
      probe();
    }
  };

  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted && scheduler.onPageShowPersisted(Date.now())) {
      probe();
    }
  };

  const onOnline = () => {
    if (scheduler.onOnline(Date.now())) {
      probe();
    }
  };

  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("online", onOnline);
  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pageshow", onPageShow);
    window.removeEventListener("online", onOnline);
  };
}
