import { Suspense, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useAppStore } from "../../stores/app-store";
import { useProjectActions } from "./use-project-actions";
import { useProjectZipActions } from "./use-project-zip-actions";
import { ProjectAvatar } from "./ProjectAvatar";
import { FullBackupConfirmDialog } from "./FullBackupConfirmDialog";
import { DeleteSpaceDialog } from "./DeleteSpaceDialog";
import { Button } from "../../components/ui/button";
import { Avatar, AvatarFallback } from "../../components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import {
  ArchiveIcon,
  CheckIcon,
  ChevronsUpDownIcon,
  CloudDownloadIcon,
  CloudIcon,
  FolderOpenIcon,
  GlobeIcon,
  Trash2Icon,
} from "lucide-react";
import { BrowserCreateProjectDialog } from "../onboarding/BrowserCreateProjectDialog";
import { useHostBridge } from "../../context/host-bridge-context";
import { useProjectCtxOrNull } from "../../context/project-context";
import { usePointer } from "../../hooks/use-pointer";
import { useViewport } from "../../hooks/use-viewport";
import { useFeature } from "../../lib/use-feature";
import { lazyWithRetry } from "../../lib/lazy-with-retry";
import { projectNameInitial } from "../../lib/project-name";
import { useAppUiStore } from "../../stores/app-ui-store";

const BasicInfoSettingsDialog = lazyWithRetry(() =>
  import("../project-settings/basic-info-settings").then((m) => ({
    default: m.BasicInfoSettingsDialog,
  })),
);
const WelcomePageSettingsDialog = lazyWithRetry(() =>
  import("../project-settings/welcome-page-settings").then((m) => ({
    default: m.WelcomePageSettingsDialog,
  })),
);
const ThemeSettingsDialog = lazyWithRetry(() =>
  import("../project-settings/theme-settings").then((m) => ({
    default: m.ThemeSettingsDialog,
  })),
);
const SidePanelSettingsDialog = lazyWithRetry(() =>
  import("../project-settings/side-panel-settings").then((m) => ({
    default: m.SidePanelSettingsDialog,
  })),
);
const FloatingPanelsSettingsDialog = lazyWithRetry(() =>
  import("../project-settings/floating-panels-settings").then((m) => ({
    default: m.FloatingPanelsSettingsDialog,
  })),
);
const ProjectMarketDialog = lazyWithRetry(() =>
  import("../project-market/ProjectMarketDialog").then((m) => ({
    default: m.ProjectMarketDialog,
  })),
);
const CloudSyncSettingsDialog = lazyWithRetry(() =>
  import("../cloud-sync").then((m) => ({
    default: m.CloudSyncSettingsDialog,
  })),
);
const CloudSpacePickerDialog = lazyWithRetry(() =>
  import("../cloud-sync").then((m) => ({
    default: m.CloudSpacePickerDialog,
  })),
);
import { useGlobalRpc, useProjectRpc } from "../../lib/use-connection";
import { useCloudSyncStatus } from "../../queries/cloud-sync";
import { useCustomSidePanel } from "../../queries/custom-side-panel";
import { useCustomSidePanelStore } from "../../stores/custom-side-panel-store";
import { cn } from "../../lib/utils";
import { useI18n } from "@spherse/i18n/react";

function isMacPlatform(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform ?? nav.platform ?? "";
  return /mac/i.test(platform);
}

interface ProjectSwitcherProps {
  className?: string;
  align?: "start" | "end";
}

export function ProjectSwitcher({ className, align = "start" }: ProjectSwitcherProps) {
  const { t } = useI18n();
  const bridge = useHostBridge();
  const projects = useAppStore((state) => state.projects);
  const activeProjectId = useAppStore((state) => state.activeProjectId);
  const openProjectEnabled = useFeature("open-project");
  const isCreateNameMode = Boolean(bridge.browserProject);
  const closeProjectEnabled = useFeature("close-project");
  const openProjectFolderEnabled = useFeature("open-project-folder");
  const projectExportEnabled = useFeature("project-export");
  const projectDeleteEnabled = useFeature("project-delete");
  const projectZipImportEnabled = useFeature("project-zip-import");
  const marketEnabled = useFeature("project-marketplace");
  const cloudSyncEnabled = useFeature("cloud-sync");
  const cloudSyncOpenEnabled = useFeature("cloud-sync-open");
  const [marketOpen, setMarketOpen] = useState(false);
  const [marketMounted, setMarketMounted] = useState(false);
  const [cloudPickerOpen, setCloudPickerOpen] = useState(false);
  const [cloudPickerMounted, setCloudPickerMounted] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [fullBackupProjectId, setFullBackupProjectId] = useState<string | null>(null);
  const [deleteProjectId, setDeleteProjectId] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [suppressMenuReturnFocus, setSuppressMenuReturnFocus] = useState(false);
  const isNarrow = useViewport() === "narrow";
  const openSubOnHover = usePointer() === "fine";
  const showSearchShortcut = !isNarrow && openSubOnHover;
  const macPlatform = isMacPlatform();
  const inProjectScope = useProjectCtxOrNull() !== null;
  const openGlobalSearch = useAppUiStore((state) => state.setGlobalSearchOpen);
  const subMenuSide = isNarrow ? "bottom" : "right";
  const subMenuSideOffset = isNarrow ? 4 : 0;
  const subMenuAlignOffset = isNarrow ? 0 : -3;
  const zipInputRef = useRef<HTMLInputElement>(null);
  const {
    handleAddProject,
    handleSelectProject,
    handleCloseProject,
    handleDeleteProject,
    handleOpenProjectFolder,
  } = useProjectActions({ onCreateProjectOpenChange: setCreateProjectOpen });
  const {
    importing,
    exporting,
    handleImportZipFile,
    handleExportProject,
    exportProjectForBackup,
  } = useProjectZipActions();
  const [basicInfoProjectId, setBasicInfoProjectId] = useState<string | null>(null);
  const basicInfoProject = basicInfoProjectId ? projects.get(basicInfoProjectId) : null;
  const basicInfoRpc = useProjectRpc(basicInfoProjectId);
  const [settingsProjectId, setSettingsProjectId] = useState<string | null>(null);
  const settingsProject = settingsProjectId ? projects.get(settingsProjectId) : null;
  const settingsRpc = useProjectRpc(settingsProjectId);
  const [themeSettingsProjectId, setThemeSettingsProjectId] = useState<string | null>(null);
  const themeSettingsProject = themeSettingsProjectId ? projects.get(themeSettingsProjectId) : null;
  const themeRpc = useProjectRpc(themeSettingsProjectId);
  const [sidePanelSettingsProjectId, setSidePanelSettingsProjectId] = useState<string | null>(null);
  const sidePanelSettingsProject = sidePanelSettingsProjectId
    ? projects.get(sidePanelSettingsProjectId)
    : null;
  const sidePanelSettingsRpc = useProjectRpc(sidePanelSettingsProjectId);
  const [floatingPanelsSettingsProjectId, setFloatingPanelsSettingsProjectId] = useState<string | null>(null);
  const floatingPanelsSettingsProject = floatingPanelsSettingsProjectId
    ? projects.get(floatingPanelsSettingsProjectId)
    : null;
  const floatingPanelsSettingsRpc = useProjectRpc(floatingPanelsSettingsProjectId);
  const [cloudSyncSettingsProjectId, setCloudSyncSettingsProjectId] = useState<string | null>(null);
  const cloudSyncSettingsProject = cloudSyncSettingsProjectId
    ? projects.get(cloudSyncSettingsProjectId)
    : null;
  const cloudSyncSettingsRpc = useProjectRpc(cloudSyncSettingsProjectId);

  const globalRpc = useGlobalRpc();
  const activeProjectRpc = useProjectRpc(activeProjectId);
  const activeCloudSyncStatus = useCloudSyncStatus(
    activeProjectId,
    activeProjectRpc,
    cloudSyncEnabled && Boolean(activeProjectId),
  );
  const hasCloudSyncAttention =
    Boolean(activeCloudSyncStatus.data) &&
    (activeCloudSyncStatus.data!.pendingConflicts.length > 0 ||
      activeCloudSyncStatus.data!.phase === "error" ||
      activeCloudSyncStatus.data!.phase === "paused_deleted" ||
      activeCloudSyncStatus.data!.phase === "paused_forbidden");
  const { data: customSidePanelData, isError: customSidePanelError } = useCustomSidePanel(
    activeProjectId,
    activeProjectRpc,
  );
  const customSidePanelPath = customSidePanelError ? null : customSidePanelData?.path;
  const customSidePanelActive = useCustomSidePanelStore(
    (state) => activeProjectId != null && state.isActive(activeProjectId),
  );
  const toggleCustomSidePanel = useCustomSidePanelStore((state) => state.toggle);

  const sortedProjects = Array.from(projects.values()).sort((a, b) =>
    b.lastOpened.localeCompare(a.lastOpened),
  );
  const activeProject = activeProjectId ? projects.get(activeProjectId) : null;
  const deleteTargetProject = deleteProjectId ? projects.get(deleteProjectId) : null;
  const switcherLabel = activeProject?.name ?? t("project-panel.projects");

  useEffect(() => {
    if (deleteProjectId !== null && !deleteTargetProject) {
      setDeleteProjectId(null);
    }
  }, [deleteProjectId, deleteTargetProject]);

  const menuFinalFocus = suppressMenuReturnFocus ? false : undefined;

  return (
    <>
      <DropdownMenu
        open={menuOpen}
        onOpenChange={(open) => {
          setMenuOpen(open);
          if (open) setSuppressMenuReturnFocus(false);
        }}
      >
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              data-project-switcher
              className={cn(
                "h-8 min-w-0 flex-1 justify-start gap-2 px-2 font-normal",
                className,
              )}
              title={switcherLabel}
            />
          }
        >
          <Avatar className="size-4 shrink-0 rounded-xs">
            <AvatarFallback className="rounded-xs bg-background text-3xs font-semibold text-foreground">
              {projectNameInitial(switcherLabel)}
            </AvatarFallback>
          </Avatar>
          <span className="truncate text-xs">{switcherLabel}</span>
          {hasCloudSyncAttention && (
            <span
              className="size-1.5 shrink-0 rounded-full bg-destructive"
              aria-hidden="true"
            />
          )}
          <ChevronsUpDownIcon className="ms-auto size-3.5 shrink-0 text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align={align} className="w-56" finalFocus={menuFinalFocus}>
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t("project-panel.projects")}</DropdownMenuLabel>
            {sortedProjects.map((info) => {
              const projectId = info.id;
              const active = projectId === activeProjectId;
              return (
                <DropdownMenuItem
                  key={projectId}
                  className="pr-2 pl-2"
                  onClick={() => handleSelectProject(projectId)}
                >
                  <ProjectAvatar name={info.name} active={active} size="sm" />
                  <span className="truncate">{info.name}</span>
                  {active && <CheckIcon className="ms-auto" />}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuGroup>
          {activeProject && activeProjectId && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={customSidePanelPath == null}
                onClick={() => toggleCustomSidePanel(activeProjectId)}
              >
                {customSidePanelActive && customSidePanelPath != null
                  ? t("project-panel.showDefaultSidePanel")
                  : t("project-panel.showCustomSidePanel")}
              </DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger openOnHover={openSubOnHover}>
                  {t("project-panel.settings")}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent
                  side={subMenuSide}
                  sideOffset={subMenuSideOffset}
                  alignOffset={subMenuAlignOffset}
                  finalFocus={menuFinalFocus}
                >
                  <DropdownMenuItem
                    onClick={() => {
                      setSuppressMenuReturnFocus(true);
                      setBasicInfoProjectId(activeProjectId);
                    }}
                  >
                    {t("project-panel.settings.basicInfo")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => {
                      setSuppressMenuReturnFocus(true);
                      setSettingsProjectId(activeProjectId);
                    }}
                  >
                    {t("project-panel.settings.welcomePage")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => {
                      setSuppressMenuReturnFocus(true);
                      setThemeSettingsProjectId(activeProjectId);
                    }}
                  >
                    {t("project-panel.settings.theme")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => {
                      setSuppressMenuReturnFocus(true);
                      setSidePanelSettingsProjectId(activeProjectId);
                    }}
                  >
                    {t("project-panel.settings.sidePanel")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => {
                      setSuppressMenuReturnFocus(true);
                      setFloatingPanelsSettingsProjectId(activeProjectId);
                    }}
                  >
                    {t("project-panel.settings.floatingPanels")}
                  </DropdownMenuItem>
                  {cloudSyncEnabled && (
                    <DropdownMenuItem
                      onClick={() => {
                        setSuppressMenuReturnFocus(true);
                        setCloudSyncSettingsProjectId(activeProjectId);
                      }}
                    >
                      <CloudIcon className="me-1.5 size-3.5" />
                      {t("project-panel.settings.cloudSync")}
                    </DropdownMenuItem>
                  )}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              {projectExportEnabled && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger openOnHover={openSubOnHover} disabled={exporting}>
                    {t("project-panel.exportProject")}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent
                    side={subMenuSide}
                    sideOffset={subMenuSideOffset}
                    alignOffset={subMenuAlignOffset}
                    finalFocus={menuFinalFocus}
                  >
                    <DropdownMenuItem
                      disabled={exporting}
                      onClick={() => {
                        setSuppressMenuReturnFocus(true);
                        setFullBackupProjectId(activeProjectId);
                      }}
                    >
                      {t("project-panel.exportProject.full")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={exporting}
                      onClick={() => void handleExportProject(activeProjectId, "template")}
                    >
                      {t("project-panel.exportProject.template")}
                    </DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}
              {inProjectScope && (
                <DropdownMenuItem
                  closeOnClick={false}
                  aria-keyshortcuts={showSearchShortcut ? (macPlatform ? "Meta+P" : "Control+P") : undefined}
                  onClick={() => {
                    flushSync(() => {
                      setSuppressMenuReturnFocus(true);
                      setMenuOpen(false);
                      openGlobalSearch(true);
                    });
                    document
                      .querySelector<HTMLInputElement>("[data-global-search-input]")
                      ?.focus({ preventScroll: true });
                  }}
                >
                  {t("global-search.search")}
                  {showSearchShortcut && (
                    <DropdownMenuShortcut aria-hidden="true">
                      {macPlatform ? "⌘P" : "Ctrl P"}
                    </DropdownMenuShortcut>
                  )}
                </DropdownMenuItem>
              )}
              {openProjectFolderEnabled && (
                <DropdownMenuItem onClick={() => handleOpenProjectFolder(activeProjectId)}>
                  {t("project-panel.openProjectFolder")}
                </DropdownMenuItem>
              )}
              {closeProjectEnabled && (
                <DropdownMenuItem onClick={() => handleCloseProject(activeProjectId)}>
                  {t("project-panel.closeProject")}
                </DropdownMenuItem>
              )}
              {projectDeleteEnabled && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger openOnHover={openSubOnHover}>
                    {t("project-panel.more")}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent
                    side={subMenuSide}
                    sideOffset={subMenuSideOffset}
                    alignOffset={subMenuAlignOffset}
                    finalFocus={menuFinalFocus}
                  >
                    <DropdownMenuItem
                      variant="destructive"
                      disabled={exporting || importing}
                      onClick={() => {
                        setSuppressMenuReturnFocus(true);
                        setDeleteProjectId(activeProjectId);
                      }}
                    >
                      <Trash2Icon />
                      {t("project-panel.deleteProject")}
                    </DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}
            </>
          )}
          {openProjectEnabled && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t("project-panel.addProject")}</DropdownMenuLabel>
                {marketEnabled && (
                  <DropdownMenuItem
                    onClick={() => {
                      setSuppressMenuReturnFocus(true);
                      setMarketMounted(true);
                      setMarketOpen(true);
                    }}
                  >
                    <GlobeIcon />
                    {t("project-panel.openProjectMenu.market")}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onClick={() => {
                    if (isCreateNameMode) setSuppressMenuReturnFocus(true);
                    void handleAddProject();
                  }}
                >
                  <FolderOpenIcon />
                  {isCreateNameMode
                    ? t("project-panel.openProjectMenu.localCreate")
                    : t("project-panel.openProjectMenu.local")}
                </DropdownMenuItem>
                {projectZipImportEnabled && (
                  <DropdownMenuItem
                    disabled={importing}
                    onClick={() => zipInputRef.current?.click()}
                  >
                    <ArchiveIcon />
                    {t("project-panel.openProjectMenu.importZip")}
                  </DropdownMenuItem>
                )}
                {cloudSyncOpenEnabled && globalRpc && (
                  <DropdownMenuItem
                    onClick={() => {
                      setSuppressMenuReturnFocus(true);
                      setCloudPickerMounted(true);
                      setCloudPickerOpen(true);
                    }}
                  >
                    <CloudDownloadIcon />
                    {t("project-panel.openProjectMenu.openFromCloud")}
                  </DropdownMenuItem>
                )}
              </DropdownMenuGroup>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {basicInfoProject && basicInfoRpc && basicInfoProjectId && (
        <Suspense fallback={null}>
          <BasicInfoSettingsDialog
            key={basicInfoProjectId}
            projectId={basicInfoProjectId}
            rpc={basicInfoRpc}
            open={true}
            onOpenChange={(open) => { if (!open) setBasicInfoProjectId(null); }}
          />
        </Suspense>
      )}
      {settingsProject && settingsRpc && settingsProjectId && (
        <Suspense fallback={null}>
          <WelcomePageSettingsDialog
            key={settingsProjectId}
            projectId={settingsProjectId}
            rpc={settingsRpc}
            open={true}
            onOpenChange={(open) => { if (!open) setSettingsProjectId(null); }}
          />
        </Suspense>
      )}
      {themeSettingsProject && themeRpc && themeSettingsProjectId && (
        <Suspense fallback={null}>
          <ThemeSettingsDialog
            key={themeSettingsProjectId}
            projectId={themeSettingsProjectId}
            rpc={themeRpc}
            open={true}
            onOpenChange={(open) => { if (!open) setThemeSettingsProjectId(null); }}
          />
        </Suspense>
      )}
      {sidePanelSettingsProject && sidePanelSettingsRpc && sidePanelSettingsProjectId && (
        <Suspense fallback={null}>
          <SidePanelSettingsDialog
            key={sidePanelSettingsProjectId}
            projectId={sidePanelSettingsProjectId}
            rpc={sidePanelSettingsRpc}
            open={true}
            onOpenChange={(open) => { if (!open) setSidePanelSettingsProjectId(null); }}
          />
        </Suspense>
      )}
      {floatingPanelsSettingsProject && floatingPanelsSettingsRpc && floatingPanelsSettingsProjectId && (
        <Suspense fallback={null}>
          <FloatingPanelsSettingsDialog
            key={floatingPanelsSettingsProjectId}
            projectId={floatingPanelsSettingsProjectId}
            rpc={floatingPanelsSettingsRpc}
            open={true}
            onOpenChange={(open) => { if (!open) setFloatingPanelsSettingsProjectId(null); }}
          />
        </Suspense>
      )}
      {cloudSyncSettingsProject && cloudSyncSettingsRpc && cloudSyncSettingsProjectId && (
        <Suspense fallback={null}>
          <CloudSyncSettingsDialog
            key={cloudSyncSettingsProjectId}
            projectId={cloudSyncSettingsProjectId}
            rpc={cloudSyncSettingsRpc}
            open={true}
            onOpenChange={(open) => { if (!open) setCloudSyncSettingsProjectId(null); }}
          />
        </Suspense>
      )}
      {projectExportEnabled && (
        <FullBackupConfirmDialog
          open={fullBackupProjectId !== null}
          onOpenChange={(open) => {
            if (!open) setFullBackupProjectId(null);
          }}
          disabled={exporting}
          onConfirm={() => {
            const targetId = fullBackupProjectId;
            setFullBackupProjectId(null);
            if (targetId) void handleExportProject(targetId, "full");
          }}
        />
      )}
      {projectDeleteEnabled && (
        <DeleteSpaceDialog
          open={deleteProjectId !== null && deleteTargetProject != null}
          projectId={deleteProjectId}
          projectName={deleteTargetProject?.name ?? ""}
          exporting={exporting}
          onOpenChange={(open) => {
            if (!open) setDeleteProjectId(null);
          }}
          onDownloadBackup={(targetId) => exportProjectForBackup(targetId, "full")}
          onConfirmDelete={async (targetId, targetName) => {
            await handleDeleteProject(targetId, targetName);
            setDeleteProjectId(null);
          }}
        />
      )}
      {createProjectOpen && (
        <BrowserCreateProjectDialog open={createProjectOpen} onOpenChange={setCreateProjectOpen} />
      )}
      {globalRpc && marketEnabled && (marketOpen || marketMounted) && (
        <Suspense fallback={null}>
          <ProjectMarketDialog
            open={marketOpen}
            onOpenChange={setMarketOpen}
            rpc={globalRpc}
          />
        </Suspense>
      )}
      {globalRpc && cloudSyncOpenEnabled && (cloudPickerOpen || cloudPickerMounted) && (
        <Suspense fallback={null}>
          <CloudSpacePickerDialog
            open={cloudPickerOpen}
            onOpenChange={setCloudPickerOpen}
            rpc={globalRpc}
          />
        </Suspense>
      )}
      {projectZipImportEnabled && (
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
    </>
  );
}
