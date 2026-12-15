import { useEffect, useRef } from "react";
import { useBusSubscription } from "../../../hooks/useBusSubscription";
import { useReconnectedSync } from "../../../hooks/useReconnectedSync";
import { useProjectCtx } from "../../../context/project-context";
import { invalidateThemeSettings, THEME_SETTINGS_CSS_PATH } from "../../../queries/theme-settings";
import { extractAgentThemeSlug, useAgentThemeStore } from "../../../stores/agent-theme-store";

const AGENT_THEME_DEBOUNCE_MS = 250;

export function ThemeQueryBridge() {
  const { projectId } = useProjectCtx();
  const agentThemeTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const timers = agentThemeTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, [projectId]);

  useBusSubscription(projectId, "fs-watch", (_type, payload) => {
    const changedPath = (payload as { path?: string } | null)?.path?.replace(/\\/g, "/");
    if (!changedPath) return;
    if (changedPath === THEME_SETTINGS_CSS_PATH) {
      void invalidateThemeSettings(projectId);
      return;
    }
    const slug = extractAgentThemeSlug(changedPath);
    if (!slug) return;
    const timers = agentThemeTimersRef.current;
    const existing = timers.get(slug);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      timers.delete(slug);
      useAgentThemeStore.getState().bumpAgent(projectId, slug);
    }, AGENT_THEME_DEBOUNCE_MS);
    timers.set(slug, timer);
  });

  useReconnectedSync(() => {
    void invalidateThemeSettings(projectId);
    useAgentThemeStore.getState().bumpProject(projectId);
  });

  return null;
}
