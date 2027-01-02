import { Suspense, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useI18n } from "@spherse/i18n/react";
import { toast } from "sonner";
import { SettingsIcon } from "lucide-react";
import { useAppStore } from "../../stores/app-store";
import { useAppUiStore } from "../../stores/app-ui-store";
import { useHostBridge } from "../../context/host-bridge-context";
import { useGlobalRpc } from "../../lib/use-connection";
import { useFeature } from "../../lib/use-feature";
import { useQuickStartProject } from "../../hooks/use-quick-start-project";
import { useRuntimeCapabilities } from "../../queries/capabilities";
import { lazyWithRetry } from "../../lib/lazy-with-retry";
import { BrowserCreateProjectDialog } from "./BrowserCreateProjectDialog";
import { ProjectSwitcher } from "../project-panel/ProjectSwitcher";
import { useProjectZipActions } from "../project-panel/use-project-zip-actions";
import { DebugTools } from "../debug-tools";
import { Button } from "../../components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/ui/tooltip";

const ProjectMarketDialog = lazyWithRetry(() =>
  import("../project-market/ProjectMarketDialog").then((m) => ({
    default: m.ProjectMarketDialog,
  })),
);
const CloudSpacePickerDialog = lazyWithRetry(() =>
  import("../cloud-sync").then((m) => ({
    default: m.CloudSpacePickerDialog,
  })),
);

export function OnboardingPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const bridge = useHostBridge();
  const projects = useAppStore((state) => state.projects);
  const openProject = useAppStore((state) => state.openProject);
  const openSettings = useAppUiStore((s) => s.openSettings);
  const settingsModalOpen = useAppUiStore((s) => s.settingsModalOpen);
  const globalRpc = useGlobalRpc();
  const settingsEnabled = useFeature("settings");
  const cloudAuthEnabled = useFeature("cloud-auth");
  const marketEnabled = useFeature("project-marketplace");
  const zipImportEnabled = useFeature("project-zip-import");
  const cloudSyncOpenEnabled = useFeature("cloud-sync-open");
  const runtimeCapabilities = useRuntimeCapabilities();
  const isCreateNameMode = Boolean(bridge.browserProject);
  const waitingForRuntime = isCreateNameMode && runtimeCapabilities === null;
  const {
    available: showQuickStart,
    creating: creatingQuickStart,
    createQuickStart: handleQuickStart,
  } = useQuickStartProject();
  const showMarket = Boolean(globalRpc && marketEnabled);
  const showCloudPicker = Boolean(globalRpc && cloudSyncOpenEnabled);
  const [marketOpen, setMarketOpen] = useState(false);
  const [marketMounted, setMarketMounted] = useState(false);
  const [cloudPickerOpen, setCloudPickerOpen] = useState(false);
  const [cloudPickerMounted, setCloudPickerMounted] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [settingsTooltipOpen, setSettingsTooltipOpen] = useState(true);
  const showSettingsTooltip =
    settingsTooltipOpen && !settingsModalOpen && !marketOpen && !cloudPickerOpen && !createOpen;
  const zipInputRef = useRef<HTMLInputElement>(null);
  const { importing, handleImportZipFile } = useProjectZipActions();
  const busyRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const cardCount =
    1 + (showMarket ? 1 : 0) + (zipImportEnabled ? 1 : 0) + (showCloudPicker ? 1 : 0);
  const gridClassName =
    cardCount >= 4
      ? "grid w-full max-w-4xl grid-cols-1 gap-4 sm:grid-cols-2"
      : cardCount === 3
        ? "grid w-full max-w-4xl grid-cols-1 gap-4 sm:grid-cols-3"
        : cardCount === 2
          ? "grid w-full max-w-3xl grid-cols-1 gap-4 sm:grid-cols-2"
          : "grid w-full max-w-md grid-cols-1 gap-4";

  const handleSelectDirectory = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      const projectId = await openProject(bridge);
      if (projectId && mountedRef.current) navigate(`/project/${projectId}`);
    } catch {
      toast.error(t("onboarding.error.unexpected"));
    } finally {
      busyRef.current = false;
    }
  };

  return (
    <div className="flex h-full flex-1 flex-col items-center justify-center overflow-auto bg-background px-6 pb-16 pt-10 text-foreground">
      <div className="fixed end-4 top-4 z-10 flex items-center gap-1">
        {projects.size > 0 && <ProjectSwitcher className="flex-none" align="end" />}
        <DebugTools />
        {settingsEnabled && (
          <Tooltip open={showSettingsTooltip} onOpenChange={setSettingsTooltipOpen}>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-lg"
                  onClick={() => {
                    setSettingsTooltipOpen(false);
                    openSettings();
                  }}
                  aria-label={t("project-panel.settingsTooltip")}
                >
                  <SettingsIcon />
                </Button>
              }
            />
            <TooltipContent side="bottom" align="end">
              {cloudAuthEnabled
                ? t("onboarding.settingsTooltip.authOrApiKey")
                : t("onboarding.settingsTooltip.apiKey")}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
      <header className="mb-8 text-center">
        <h1 className="mb-2 text-3xl font-semibold">{t("onboarding.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("onboarding.subtitle")}</p>
      </header>
      {waitingForRuntime ? (
        <div
          className="text-sm text-muted-foreground"
          role="status"
          aria-live="polite"
        >
          {t("onboarding.connectingRuntime")}
        </div>
      ) : (
        <div className={gridClassName}>
          {showQuickStart ? (
            <ActionCard
              title={t("onboarding.action.quickStart")}
              desc={t("onboarding.desc.quickStart")}
              disabled={creatingQuickStart}
              onClick={() => void handleQuickStart()}
            />
          ) : isCreateNameMode ? (
            <ActionCard
              title={t("onboarding.action.createEmpty")}
              desc={t("onboarding.desc.createEmpty")}
              onClick={() => setCreateOpen(true)}
            />
          ) : (
            <ActionCard
              title={t("onboarding.action.openOrCreate")}
              desc={t("onboarding.desc.openOrCreate")}
              onClick={() => void handleSelectDirectory()}
            />
          )}
          {showMarket && (
            <ActionCard
              title={t("onboarding.action.openMarket")}
              desc={t("onboarding.desc.openMarket")}
              onClick={() => {
                setMarketMounted(true);
                setMarketOpen(true);
              }}
            />
          )}
          {zipImportEnabled && (
            <ActionCard
              title={t("onboarding.action.importZip")}
              desc={t("onboarding.desc.importZip")}
              disabled={importing}
              onClick={() => zipInputRef.current?.click()}
            />
          )}
          {showCloudPicker && (
            <ActionCard
              title={t("onboarding.action.openFromCloud")}
              desc={t("onboarding.desc.openFromCloud")}
              onClick={() => {
                setCloudPickerMounted(true);
                setCloudPickerOpen(true);
              }}
            />
          )}
        </div>
      )}
      {zipImportEnabled && (
        <input
          ref={zipInputRef}
          type="file"
          accept=".zip,application/zip,application/x-zip-compressed"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void handleImportZipFile(file);
          }}
        />
      )}
      {showMarket && globalRpc && (marketOpen || marketMounted) && (
        <Suspense fallback={null}>
          <ProjectMarketDialog
            open={marketOpen}
            onOpenChange={setMarketOpen}
            rpc={globalRpc}
          />
        </Suspense>
      )}
      {showCloudPicker && globalRpc && (cloudPickerOpen || cloudPickerMounted) && (
        <Suspense fallback={null}>
          <CloudSpacePickerDialog
            open={cloudPickerOpen}
            onOpenChange={setCloudPickerOpen}
            rpc={globalRpc}
          />
        </Suspense>
      )}
      {isCreateNameMode && !showQuickStart && (
        <BrowserCreateProjectDialog open={createOpen} onOpenChange={setCreateOpen} />
      )}
    </div>
  );
}

function ActionCard({
  title,
  desc,
  disabled = false,
  onClick,
}: {
  title: string;
  desc: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex w-full flex-col items-start gap-2 rounded-md border border-border bg-card p-5 text-start transition-colors hover:bg-accent focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
    >
      <span className="font-medium text-foreground">{title}</span>
      <span className="text-sm text-muted-foreground">{desc}</span>
    </button>
  );
}
