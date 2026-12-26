import { useEffect } from "react";
import { Outlet, useLocation } from "react-router";
import { I18nProvider } from "@spherse/i18n/react";
import { DEFAULT_LOCALE, translate } from "@spherse/i18n";
import { PageTransition } from "./components/PageTransition";
import { StartupRecoveryView } from "./components/StartupRecoveryView";
import { resolveAppTransitionKey } from "./lib/route-transition";
import { buildProjectRoute } from "./features/project-panel/use-project-actions";
import { SettingsModal } from "./features/settings";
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
import { applyDocumentTheme } from "./lib/document-theme";
import { useSettingsStore } from "./stores/settings-store";
import { useStartupRestore } from "./hooks/use-startup-restore";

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
  const bridge = useHostBridge();
  const settingsEnabled = useFeature("settings");
  const initializing = useAppStore((state) => state.initializing);
  const restoreError = useAppStore((state) => state.restoreError);
  const settingsModalOpen = useAppUiStore((state) => state.settingsModalOpen);
  const setSettingsModalOpen = useAppUiStore((state) => state.setSettingsModalOpen);
  const locale = useSettingsStore((state) => state.locale);
  const theme = useSettingsStore((state) => state.theme);
  const prefsLoaded = useSettingsStore((state) => state.loaded);
  const loadPrefs = useSettingsStore((state) => state.loadPrefs);
  const { retrying, pendingNavigation, retryRestore } = useStartupRestore({
    resolveProjectRoute: buildProjectRoute,
  });

  useEffect(() => {
    void loadPrefs(bridge);
  }, [loadPrefs, bridge]);

  useEffect(() => {
    if (!prefsLoaded) return;
    applyDocumentTheme(theme);
  }, [prefsLoaded, theme]);

  if (initializing || (restoreError === null && pendingNavigation)) {
    return (
      <div data-app-root className="flex h-dvh items-center justify-center bg-background text-muted-foreground">
        {translate(locale ?? DEFAULT_LOCALE, "app.loading")}
      </div>
    );
  }

  if (restoreError) {
    return (
      <I18nProvider locale={locale ?? DEFAULT_LOCALE}>
        <TooltipProvider>
          <div data-app-root className="relative flex h-dvh overflow-hidden bg-background text-foreground">
            <StartupRecoveryView
              errorKind={restoreError.kind}
              retrying={retrying}
              onRetry={retryRestore}
              onReload={() => window.location.reload()}
            />
            <Toaster />
          </div>
        </TooltipProvider>
      </I18nProvider>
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
