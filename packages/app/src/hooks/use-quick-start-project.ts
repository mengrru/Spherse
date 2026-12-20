import { useCallback, useEffect, useRef, useState } from "react";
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

export function useQuickStartProject(options?: UseQuickStartProjectOptions) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const bridge = useHostBridge();
  const locale = useSettingsStore((s) => s.locale);
  const quickStartFeature = useFeature("browser-quick-start");
  const available = quickStartFeature && Boolean(bridge.project?.createQuickStartProject);
  const [creating, setCreating] = useState(false);
  const busyRef = useRef(false);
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
    const createQuickStartProject = bridge.project?.createQuickStartProject;
    if (busyRef.current || !createQuickStartProject) return;
    busyRef.current = true;
    setCreating(true);
    try {
      const { projectId } = await createQuickStartProject({
        name: t("onboarding.quickStart.defaultProjectName"),
        locale,
      });
      if (!projectId) throw new Error("quick start project creation returned no id");
      const store = useAppStore.getState();
      await store.refreshProjects(bridge);
      if (!mountedRef.current) return;
      await store.setActiveProject(bridge, projectId);
      if (!mountedRef.current) return;
      onBeforeNavigateRef.current?.(projectId);
      navigate(`/project/${projectId}`);
    } catch {
      toast.error(t("onboarding.error.unexpected"));
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setCreating(false);
    }
  }, [bridge, locale, navigate, t]);

  return { available, creating, createQuickStart };
}
