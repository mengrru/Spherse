import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { useNavigate } from "react-router";
import { useI18n } from "@spherse/i18n/react";
import { toast } from "sonner";
import { useHostBridge } from "../context/host-bridge-context";
import { useFeature } from "../lib/use-feature";
import { useAppStore } from "../stores/app-store";
import { useSettingsStore } from "../stores/settings-store";

interface UseQuickStartProjectOptions {
  onBeforeNavigate?: (projectId: string) => void;
}

let quickStartInFlight = false;
const listeners = new Set<() => void>();

function setQuickStartInFlight(next: boolean) {
  if (quickStartInFlight === next) return;
  quickStartInFlight = next;
  for (const listener of listeners) {
    listener();
  }
}

function subscribeQuickStart(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getQuickStartInFlight() {
  return quickStartInFlight;
}

export function useQuickStartProject(options?: UseQuickStartProjectOptions) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const bridge = useHostBridge();
  const locale = useSettingsStore((s) => s.locale);
  const quickStartFeature = useFeature("browser-quick-start");
  const available = quickStartFeature && Boolean(bridge.browserProject?.createQuickStartProject);
  const creating = useSyncExternalStore(
    subscribeQuickStart,
    getQuickStartInFlight,
    getQuickStartInFlight,
  );
  const mountedRef = useRef(true);
  const onBeforeNavigateRef = useRef(options?.onBeforeNavigate);

  useEffect(() => {
    onBeforeNavigateRef.current = options?.onBeforeNavigate;
  }, [options?.onBeforeNavigate]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const createQuickStart = useCallback(async () => {
    const createQuickStartProject = bridge.browserProject?.createQuickStartProject;
    if (quickStartInFlight || !createQuickStartProject) return;
    setQuickStartInFlight(true);
    try {
      const { projectId } = await createQuickStartProject({
        name: t("onboarding.quickStart.defaultProjectName"),
        locale,
      });
      if (!projectId) throw new Error("quick start project creation returned no id");
      await useAppStore.getState().refreshProjects(bridge);
      if (!useAppStore.getState().projects.has(projectId)) {
        throw new Error("created project missing after refresh");
      }
      if (!mountedRef.current) return;
      onBeforeNavigateRef.current?.(projectId);
      navigate(`/project/${projectId}`);
    } catch {
      toast.error(t("onboarding.error.unexpected"));
    } finally {
      setQuickStartInFlight(false);
    }
  }, [bridge, locale, navigate, t]);

  return { available, creating, createQuickStart };
}
