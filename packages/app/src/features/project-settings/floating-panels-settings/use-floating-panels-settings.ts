import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { MAX_FLOATING_PANELS } from "@spherse/contracts";
import { useI18n } from "@spherse/i18n/react";
import type { ProjectRpcClient } from "../../../lib/rpc/typed";
import type { FloatingPanelConfig } from "../../../lib/types";
import { normalizeFloatingPanelPath } from "../../../lib/project-page-paths";
import { useProjectFileTree } from "../../../queries/content";
import {
  addFloatingPanelSetting,
  removeFloatingPanelSetting,
  updateFloatingPanelSetting,
  useFloatingPanels,
} from "../../../queries/floating-panels";
import { useResetFloatingPanelLayout } from "../../floating-panels";

const MAX_PANEL_NAME_LENGTH = 64;

export function useFloatingPanelsSettings(
  projectId: string,
  rpc: ProjectRpcClient,
  open: boolean,
) {
  const { t } = useI18n();
  const [newPath, setNewPath] = useState("");
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);

  const panelsQuery = useFloatingPanels(open ? projectId : null, open ? rpc : null);
  const fileTreeQuery = useProjectFileTree(projectId, rpc, { enabled: open });
  const resetFloatingPanelLayout = useResetFloatingPanelLayout();

  useEffect(() => {
    if (!open || !panelsQuery.isError) return;
    toast.error(
      t("floating-panels-settings.loadFailed", {
        message: (panelsQuery.error as Error)?.message ?? "",
      }),
    );
  }, [open, panelsQuery.isError, panelsQuery.error, t]);

  const panels = useMemo(() => panelsQuery.data?.panels ?? [], [panelsQuery.data?.panels]);
  const fileTree = useMemo(() => fileTreeQuery.data ?? [], [fileTreeQuery.data]);
  const existingPaths = useMemo(() => new Set(panels.map((p) => p.path)), [panels]);
  const limitReached = panels.length >= MAX_FLOATING_PANELS;
  const formDisabled = busy || limitReached || panelsQuery.isPending || panelsQuery.isError;

  const handleAdd = async () => {
    if (formDisabled) return;
    const normalized = normalizeFloatingPanelPath(newPath);
    if (!normalized) {
      toast.error(t("floating-panels-settings.invalidPath"));
      return;
    }
    if (existingPaths.has(normalized)) {
      toast.error(t("floating-panels-settings.duplicatePath"));
      return;
    }
    const trimmedName = newName.trim();
    if (trimmedName.length > MAX_PANEL_NAME_LENGTH) {
      toast.error(t("floating-panels-settings.nameTooLong"));
      return;
    }

    setBusy(true);
    try {
      await addFloatingPanelSetting(projectId, rpc, {
        path: normalized,
        ...(trimmedName ? { name: trimmedName } : {}),
      });
      setNewPath("");
      setNewName("");
      toast.success(t("floating-panels-settings.added"));
    } catch (err) {
      toast.error(t("floating-panels-settings.saveFailed", { message: (err as Error).message }));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleHidden = async (panel: FloatingPanelConfig) => {
    if (busy) return;
    setBusy(true);
    try {
      await updateFloatingPanelSetting(projectId, rpc, panel.id, { hidden: !panel.hidden });
      toast.success(t("floating-panels-settings.updated"));
    } catch (err) {
      toast.error(t("floating-panels-settings.saveFailed", { message: (err as Error).message }));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async (
    panel: FloatingPanelConfig,
    draft: { path: string; name: string },
  ): Promise<boolean> => {
    if (busy) return false;
    const normalized = normalizeFloatingPanelPath(draft.path);
    if (!normalized) {
      toast.error(t("floating-panels-settings.invalidPath"));
      return false;
    }
    if (panels.some((other) => other.id !== panel.id && other.path === normalized)) {
      toast.error(t("floating-panels-settings.duplicatePath"));
      return false;
    }
    const trimmedName = draft.name.trim();
    if (trimmedName.length > MAX_PANEL_NAME_LENGTH) {
      toast.error(t("floating-panels-settings.nameTooLong"));
      return false;
    }

    setBusy(true);
    try {
      await updateFloatingPanelSetting(projectId, rpc, panel.id, {
        path: normalized,
        name: trimmedName ? trimmedName : null,
      });
      toast.success(t("floating-panels-settings.updated"));
      return true;
    } catch (err) {
      toast.error(t("floating-panels-settings.saveFailed", { message: (err as Error).message }));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleResetLayout = (panel: FloatingPanelConfig) => {
    resetFloatingPanelLayout(projectId, panel.id);
    toast.success(t("floating-panels-settings.resetDone"));
  };

  const handleDelete = async (panel: FloatingPanelConfig) => {
    if (busy) return;
    setBusy(true);
    try {
      await removeFloatingPanelSetting(projectId, rpc, panel.id);
      resetFloatingPanelLayout(projectId, panel.id);
      toast.success(t("floating-panels-settings.removed"));
    } catch (err) {
      toast.error(t("floating-panels-settings.saveFailed", { message: (err as Error).message }));
    } finally {
      setBusy(false);
    }
  };

  return {
    panels,
    fileTree,
    existingPaths,
    limitReached,
    busy,
    formDisabled,
    isPending: panelsQuery.isPending,
    isError: panelsQuery.isError,
    errorMessage: (panelsQuery.error as Error | null)?.message ?? "",
    newPath,
    setNewPath,
    newName,
    setNewName,
    handleAdd,
    handleToggleHidden,
    handleSaveEdit,
    handleResetLayout,
    handleDelete,
  };
}
