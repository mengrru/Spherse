import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Outlet, useLocation, useNavigate } from "react-router";
import { PageTransition } from "./components/PageTransition";
import { resolveAppTransitionKey } from "./lib/route-transition";
import { buildProjectRoute } from "./features/project-panel/use-project-actions";
import { SettingsModal } from "./features/settings";
import { TooltipProvider } from "./components/ui/tooltip";
import { Toaster } from "./components/ui/sonner";
import { ApprovalNoticeBridge } from "./features/chat/ApprovalNoticeBridge";
import { UpdateNoticeBridge } from "./features/settings/UpdateNoticeBridge";
import { AuthNoticeBridge } from "./features/settings/AuthNoticeBridge";
import { ConnectionCapabilitiesBridge } from "./layouts/ConnectionCapabilitiesBridge";
import { createRpcGlobalApiClient } from "./lib/rpc/api-adapter";
import { getSharedRpcClient } from "./lib/rpc/shared";
import { prefetchConnectionCapabilities } from "./queries/capabilities";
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

function AppOutletTransition() {
  const location = useLocation();
  return (
    <PageTransition
      transitionKey={resolveAppTransitionKey(location.pathname)}
      duration="page"
      className="flex min-h-0 flex-1 overflow-hidden"
    >
      <Outlet />
    </PageTransition>
  );
}

export function App() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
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
    restoreProjects(bridge, {
      onBeforeReady: (conn) => {
        if (!conn.baseUrl) return Promise.resolve();
        const rpcClient = getSharedRpcClient(conn.baseUrl, () => {
          const live = useAppStore.getState().connection;
          return live.baseUrl === conn.baseUrl ? live.accessToken : conn.accessToken;
        });
        const globalClient = createRpcGlobalApiClient(conn.baseUrl, conn.accessToken, rpcClient);
        return prefetchConnectionCapabilities(globalClient, queryClient);
      },
    })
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
        if (hash.startsWith("/project/") || hash.startsWith("/?")) return;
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
  }, [navigate, restoreProjects, bridge, queryClient]);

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
            <AppOutletTransition />
            {settingsModalOpen && settingsEnabled && (
              <SettingsModal onClose={() => setSettingsModalOpen(false)} />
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
