import { lazy, Suspense, useEffect } from "react";
import { Outlet, useNavigate } from "react-router";
import { buildProjectRoute } from "./features/project-panel/use-project-actions";

const SettingsModal = lazy(() =>
  import("./features/settings").then((m) => ({ default: m.SettingsModal })),
);
import { TooltipProvider } from "./components/ui/tooltip";
import { Toaster } from "./components/ui/sonner";
import { ApprovalNoticeBridge } from "./features/chat/ApprovalNoticeBridge";
import { UpdateNoticeBridge } from "./features/settings/UpdateNoticeBridge";
import { AuthNoticeBridge } from "./features/settings/AuthNoticeBridge";
import { ConnectionCapabilitiesBridge } from "./layouts/ConnectionCapabilitiesBridge";
import { useAppStore } from "./stores/app-store";
import { useAppUiStore } from "./stores/app-ui-store";
import { useHostBridge } from "./context/host-bridge-context";
import { useFeature } from "./lib/use-feature";
import { isIndexRoute } from "./lib/route-params";
import { I18nProvider } from "@spherse/i18n/react";
import { toast } from "sonner";
import { DEFAULT_LOCALE, translate } from "@spherse/i18n";
import { useSettingsStore } from "./stores/settings-store";
import { useBusStore } from "./stores/bus-store";
import { useReconnectedSync } from "./hooks/useReconnectedSync";

export function App() {
  const navigate = useNavigate();
  const bridge = useHostBridge();
  const settingsEnabled = useFeature("settings");
  const initializing = useAppStore((state) => state.initializing);
  const restoreProjects = useAppStore((state) => state.restoreProjects);
  const settingsModalOpen = useAppUiStore((state) => state.settingsModalOpen);
  const setSettingsModalOpen = useAppUiStore((state) => state.setSettingsModalOpen);
  const locale = useSettingsStore((state) => state.locale);
  const loadPrefs = useSettingsStore((state) => state.loadPrefs);

  // Connection-recovered compensation: re-read the project list (may have
  // changed on the server while this client was disconnected).
  useReconnectedSync(() => {
    void useAppStore.getState().refreshProjects(bridge)
      .then(() => {
        // The project the user is looking at may have disappeared server-side;
        // leaving the route pointing at it would strand the UI on a
        // "project not found" page (the old reload behavior navigated away).
        const state = useAppStore.getState();
        const match = window.location.hash.replace(/^#/, "").match(/^\/project\/([^/]+)/);
        const routeProjectId = match?.[1];
        if (routeProjectId && !state.projects.has(routeProjectId)) {
          if (state.activeProjectId) {
            navigate(`/project/${state.activeProjectId}`, { replace: true });
          } else {
            navigate("/", { replace: true });
          }
        }
      })
      .catch((err: unknown) => {
        console.warn("[app] resume project refresh failed:", err);
        toast.error(translate(locale ?? DEFAULT_LOCALE, "app.resumeSyncFailed"));
      });
  });

  useEffect(() => {
    let cancelled = false;
    restoreProjects(bridge)
      .then((projectId) => {
        if (cancelled) return;
        const hash = window.location.hash.replace(/^#/, "") || "/";
        if (!projectId) {
          // Web without any restored project (no saved connection, or the
          // desktop has zero open projects) has nothing to show on a project
          // route — e.g. right after disconnect reload — so fall back to the
          // connect page instead of stranding on "project not found".
          // A deep link into the index route (?base=&token=...) is preserved:
          // the connect page consumes those params itself.
          if (bridge.startup?.redirectMissingProjectToIndex && !isIndexRoute(hash)) {
            navigate("/", { replace: true });
          }
          return;
        }
        // Only auto-navigate when starting from the root path; if the URL already
        // points to a specific route (deep link, E2E direct entry), respect it.
        if (hash !== "/") return;
        const project = useAppStore.getState().projects.get(projectId);
        navigate(buildProjectRoute(projectId, project?.lastRoute), { replace: true });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.warn("[app] startup project restore failed:", err);
        const notice = bridge.startup?.restoreFailureNotice;
        if (notice) {
          const locale = useSettingsStore.getState().locale ?? DEFAULT_LOCALE;
          if (notice === "connect-failed") {
            toast.error(translate(locale, "mobile-connect.connectFailed", { error: (err as Error).message }));
          } else {
            toast.error(translate(locale, "onboarding.error.unexpected"));
          }
        }
        const hash = window.location.hash.replace(/^#/, "") || "/";
        if (bridge.startup?.redirectMissingProjectToIndex && !isIndexRoute(hash)) {
          navigate("/", { replace: true });
        }
      });
    void useBusStore.getState().init(bridge);
    return () => {
      cancelled = true;
    };
  }, [navigate, restoreProjects, bridge]);

  useEffect(() => {
    void loadPrefs(bridge);
  }, [loadPrefs, bridge]);

  if (initializing) {
    return (
      <div data-app-root className="flex h-dvh items-center justify-center bg-background text-muted-foreground">
        {translate(locale ?? DEFAULT_LOCALE, "app.loading")}
      </div>
    );
  }

  return (
    <I18nProvider locale={locale ?? DEFAULT_LOCALE}>
      <TooltipProvider>
        <div data-app-root className="relative flex h-dvh overflow-hidden bg-background text-foreground">
          <>
            <Outlet />
            {settingsModalOpen && settingsEnabled && (
              <Suspense fallback={null}>
                <SettingsModal onClose={() => setSettingsModalOpen(false)} />
              </Suspense>
            )}
          </>
          <Toaster />
          <ApprovalNoticeBridge />
          <UpdateNoticeBridge />
          <AuthNoticeBridge />
          <ConnectionCapabilitiesBridge />
        </div>
      </TooltipProvider>
    </I18nProvider>
  );
}
