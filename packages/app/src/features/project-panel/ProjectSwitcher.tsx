import { useState } from "react";
import { useAppStore } from "../../stores/app-store";
import { useProjectActions } from "./use-project-actions";
import { ProjectAvatar } from "./ProjectAvatar";
import { Button } from "../../components/ui/button";
import { Avatar, AvatarFallback } from "../../components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { CheckIcon, ChevronsUpDownIcon, FolderOpenIcon, GlobeIcon } from "lucide-react";
import { BrowserCreateProjectDialog } from "../onboarding/BrowserCreateProjectDialog";
import { WelcomePageSettingsDialog } from "../project-settings/welcome-page-settings";
import { ThemeSettingsDialog } from "../project-settings/theme-settings";
import { SidePanelSettingsDialog } from "../project-settings/side-panel-settings";
import { ProjectMarketDialog } from "../project-market/ProjectMarketDialog";
import { useFeature } from "../../lib/use-feature";
import { useHostBridge } from "../../context/host-bridge-context";
import { useApiClient, useGlobalApiClient } from "../../lib/use-connection";
import { useCustomSidePanel } from "../../queries/custom-side-panel";
import { useCustomSidePanelStore } from "../../stores/custom-side-panel-store";
import { cn } from "../../lib/utils";
import { useI18n } from "@spherse/i18n/react";

interface ProjectSwitcherProps {
  className?: string;
  align?: "start" | "end";
}

export function ProjectSwitcher({ className, align = "start" }: ProjectSwitcherProps) {
  const { t } = useI18n();
  const projects = useAppStore((state) => state.projects);
  const activeProjectId = useAppStore((state) => state.activeProjectId);
  const openProjectEnabled = useFeature("open-project");
  const openProjectFolderEnabled = useFeature("open-project-folder");
  const marketEnabled = useFeature("project-marketplace");
  const bridge = useHostBridge();
  const canEditProject = bridge.capabilities.content.editable;
  const [marketOpen, setMarketOpen] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const { handleAddProject, handleSelectProject, handleCloseProject, handleOpenProjectFolder } =
    useProjectActions({ onCreateProjectOpenChange: setCreateProjectOpen });
  const [settingsProjectId, setSettingsProjectId] = useState<string | null>(null);
  const settingsProject = settingsProjectId ? projects.get(settingsProjectId) : null;
  const settingsClient = useApiClient(settingsProjectId);
  const [themeSettingsProjectId, setThemeSettingsProjectId] = useState<string | null>(null);
  const themeSettingsProject = themeSettingsProjectId ? projects.get(themeSettingsProjectId) : null;
  const themeClient = useApiClient(themeSettingsProjectId);
  const [sidePanelSettingsProjectId, setSidePanelSettingsProjectId] = useState<string | null>(null);
  const sidePanelSettingsProject = sidePanelSettingsProjectId
    ? projects.get(sidePanelSettingsProjectId)
    : null;
  const sidePanelSettingsClient = useApiClient(sidePanelSettingsProjectId);

  const globalClient = useGlobalApiClient();
  const activeProjectClient = useApiClient(activeProjectId);
  const { data: customSidePanelData, isError: customSidePanelError } = useCustomSidePanel(
    activeProjectId,
    activeProjectClient,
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
  const switcherLabel = activeProject?.name ?? t("project-panel.projects");

  return (
    <>
      <DropdownMenu>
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
            <AvatarFallback className="rounded-xs bg-background text-[0.625rem] font-semibold text-foreground">
              {switcherLabel.charAt(0).toUpperCase()}
            </AvatarFallback>
          </Avatar>
          <span className="truncate text-xs">{switcherLabel}</span>
          <ChevronsUpDownIcon className="ms-auto size-3.5 shrink-0 text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align={align} className="w-56">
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
              {canEditProject && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>{t("project-panel.settings")}</DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuItem onClick={() => setSettingsProjectId(activeProjectId)}>
                      {t("project-panel.settings.welcomePage")}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setThemeSettingsProjectId(activeProjectId)}>
                      {t("project-panel.settings.theme")}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setSidePanelSettingsProjectId(activeProjectId)}>
                      {t("project-panel.settings.sidePanel")}
                    </DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}
              {openProjectFolderEnabled && (
                <DropdownMenuItem onClick={() => handleOpenProjectFolder(activeProjectId)}>
                  {t("project-panel.openProjectFolder")}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={() => handleCloseProject(activeProjectId)}>
                {t("project-panel.closeProject")}
              </DropdownMenuItem>
            </>
          )}
          {openProjectEnabled && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t("project-panel.addProject")}</DropdownMenuLabel>
                {marketEnabled && (
                  <DropdownMenuItem onClick={() => setMarketOpen(true)}>
                    <GlobeIcon />
                    {t("project-panel.openProjectMenu.market")}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={handleAddProject}>
                  <FolderOpenIcon />
                  {t("project-panel.openProjectMenu.local")}
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {settingsProject && settingsClient && settingsProjectId && (
        <WelcomePageSettingsDialog
          key={settingsProjectId}
          projectId={settingsProjectId}
          client={settingsClient}
          open={true}
          onOpenChange={(open) => { if (!open) setSettingsProjectId(null); }}
        />
      )}
      {themeSettingsProject && themeClient && themeSettingsProjectId && (
        <ThemeSettingsDialog
          key={themeSettingsProjectId}
          projectId={themeSettingsProjectId}
          client={themeClient}
          open={true}
          onOpenChange={(open) => { if (!open) setThemeSettingsProjectId(null); }}
        />
      )}
      {sidePanelSettingsProject && sidePanelSettingsClient && sidePanelSettingsProjectId && (
        <SidePanelSettingsDialog
          key={sidePanelSettingsProjectId}
          projectId={sidePanelSettingsProjectId}
          client={sidePanelSettingsClient}
          open={true}
          onOpenChange={(open) => { if (!open) setSidePanelSettingsProjectId(null); }}
        />
      )}
      {createProjectOpen && (
        <BrowserCreateProjectDialog open={createProjectOpen} onOpenChange={setCreateProjectOpen} />
      )}
      {globalClient && marketEnabled && (
        <ProjectMarketDialog
          open={marketOpen}
          onOpenChange={setMarketOpen}
          client={globalClient}
        />
      )}
    </>
  );
}
