import { useNavigate } from "react-router";
import { toast } from "sonner";
import { useI18n } from "@spherse/i18n/react";
import { useAppStore } from "../../stores/app-store";
import { useHostBridge } from "../../context/host-bridge-context";
import { closeProjectCascade, deleteProjectCascade } from "../../layouts/project-lifecycle";
import type { NavState } from "../../lib/nav-state";

export function buildProjectRoute(projectId: string, lastRoute?: string): string {
  const suffix = lastRoute?.startsWith("/") ? lastRoute : "";
  return `/project/${projectId}${suffix}`;
}

export function useProjectActions(options: { onCreateProjectOpenChange: (open: boolean) => void }) {
  const setCreateOpen = options.onCreateProjectOpenChange;
  const navigate = useNavigate();
  const { t } = useI18n();
  const bridge = useHostBridge();
  const openProject = useAppStore((s) => s.openProject);
  const openProjectFolder = useAppStore((s) => s.openProjectFolder);

  const handleAddProject = async () => {
    if (bridge.browserProject) {
      setCreateOpen(true);
      return;
    }
    try {
      const projectId = await openProject(bridge);
      if (projectId) {
        const project = useAppStore.getState().projects.get(projectId);
        navigate(buildProjectRoute(projectId, project?.lastRoute));
      }
    } catch (err) {
      console.error("[project-panel] failed to open project:", err);
      toast.error(t("project-panel.openProjectFailed"));
    }
  };

  const handleSelectProject = async (projectId: string) => {
    const project = useAppStore.getState().projects.get(projectId);
    navigate(buildProjectRoute(projectId, project?.lastRoute));
  };

  const handleCloseProject = async (projectId: string) => {
    const nextProjectId = await closeProjectCascade(bridge, projectId);
    const state: NavState = { skipLeaveGuard: true };
    if (nextProjectId) {
      const project = useAppStore.getState().projects.get(nextProjectId);
      navigate(buildProjectRoute(nextProjectId, project?.lastRoute), { state });
    } else {
      navigate("/", { state });
    }
  };

  const handleDeleteProject = async (projectId: string, projectName: string) => {
    const { nextProjectId, cleanupDeferred } = await deleteProjectCascade(bridge, projectId);
    if (cleanupDeferred) {
      toast.warning(t("project-panel.deleteDialog.deletePartialWarning", { name: projectName }));
    } else {
      toast.success(t("project-panel.deleteDialog.deleteSuccess", { name: projectName }));
    }
    const state: NavState = { skipLeaveGuard: true };
    if (nextProjectId) {
      const project = useAppStore.getState().projects.get(nextProjectId);
      navigate(buildProjectRoute(nextProjectId, project?.lastRoute), { replace: true, state });
    } else {
      navigate("/", { replace: true, state });
    }
  };

  const handleOpenProjectFolder = (projectId: string) => {
    void openProjectFolder(bridge, projectId);
  };

  return {
    handleAddProject,
    handleSelectProject,
    handleCloseProject,
    handleDeleteProject,
    handleOpenProjectFolder,
  };
}
