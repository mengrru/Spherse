import { useEffect, useMemo, useState } from "react";
import { PlusIcon } from "lucide-react";
import { toast } from "sonner";
import { MAX_FLOATING_PANELS } from "@spherse/contracts";
import { useI18n } from "@spherse/i18n/react";
import type { ApiClient } from "../../../lib/api";
import type { FloatingPanelConfig } from "../../../lib/types";
import { normalizeFloatingPanelPath } from "../../../lib/project-page-paths";
import { Button } from "../../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../../components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { useProjectFileTree } from "../../../queries/content";
import {
  addFloatingPanelSetting,
  removeFloatingPanelSetting,
  updateFloatingPanelSetting,
  useFloatingPanels,
} from "../../../queries/floating-panels";
import { useResetFloatingPanelLayout } from "../../floating-panels";
import { FloatingPanelRow } from "./FloatingPanelRow";
import { HtmlPathInput } from "./HtmlPathInput";

const MAX_PANEL_NAME_LENGTH = 64;

export function FloatingPanelsSettingsDialog({
  projectId,
  client,
  open,
  onOpenChange,
}: {
  projectId: string;
  client: ApiClient;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const [newPath, setNewPath] = useState("");
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);

  const panelsQuery = useFloatingPanels(open ? projectId : null, open ? client : null);
  const fileTreeQuery = useProjectFileTree(projectId, client, { enabled: open });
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

  const handleAdd = async () => {
    if (busy || limitReached) return;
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
      await addFloatingPanelSetting(projectId, client, {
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
      await updateFloatingPanelSetting(projectId, client, panel.id, { hidden: !panel.hidden });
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
      await updateFloatingPanelSetting(projectId, client, panel.id, {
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
      await removeFloatingPanelSetting(projectId, client, panel.id);
      resetFloatingPanelLayout(projectId, panel.id);
      toast.success(t("floating-panels-settings.removed"));
    } catch (err) {
      toast.error(t("floating-panels-settings.saveFailed", { message: (err as Error).message }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[540px]">
        <DialogHeader>
          <div className="flex items-center justify-between gap-2 pe-6">
            <DialogTitle>{t("floating-panels-settings.title")}</DialogTitle>
            <span className="rounded-md bg-muted px-2 py-0.5 text-2xs font-medium text-muted-foreground">
              {t("floating-panels-settings.count", {
                count: panels.length,
                max: MAX_FLOATING_PANELS,
              })}
            </span>
          </div>
        </DialogHeader>

        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            {t("floating-panels-settings.description", { max: MAX_FLOATING_PANELS })}
          </p>

          <FieldGroup>
            <div className="grid gap-2 sm:grid-cols-[1fr_10rem_auto] sm:items-end">
              <Field>
                <FieldLabel>{t("floating-panels-settings.pathLabel")}</FieldLabel>
                <HtmlPathInput
                  value={newPath}
                  onChange={setNewPath}
                  onSubmit={() => void handleAdd()}
                  fileTree={fileTree}
                  excludePaths={existingPaths}
                  placeholder={t("floating-panels-settings.pathPlaceholder")}
                  ariaLabel={t("floating-panels-settings.pathLabel")}
                  disabled={busy || limitReached}
                />
              </Field>
              <Field>
                <FieldLabel>{t("floating-panels-settings.nameLabel")}</FieldLabel>
                <Input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder={t("floating-panels-settings.namePlaceholder")}
                  aria-label={t("floating-panels-settings.nameLabel")}
                  disabled={busy || limitReached}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleAdd();
                    }
                  }}
                />
              </Field>
              <Button
                type="button"
                disabled={busy || limitReached || !newPath.trim()}
                onClick={() => void handleAdd()}
              >
                <PlusIcon className="size-3.5" />
                {t("floating-panels-settings.add")}
              </Button>
            </div>
          </FieldGroup>

          {limitReached && (
            <p className="text-xs text-warning">
              {t("floating-panels-settings.limitReached", { max: MAX_FLOATING_PANELS })}
            </p>
          )}

          <div className="max-h-72 space-y-2 overflow-y-auto pe-0.5">
            {panels.length === 0 ? (
              <div className="rounded-md border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
                {t("floating-panels-settings.empty")}
              </div>
            ) : (
              panels.map((panel) => {
                const otherPaths = new Set(
                  panels.filter((other) => other.id !== panel.id).map((other) => other.path),
                );
                return (
                  <FloatingPanelRow
                    key={panel.id}
                    panel={panel}
                    fileTree={fileTree}
                    otherPaths={otherPaths}
                    busy={busy}
                    onToggleHidden={(p) => void handleToggleHidden(p)}
                    onSaveEdit={handleSaveEdit}
                    onResetLayout={handleResetLayout}
                    onDelete={(p) => void handleDelete(p)}
                  />
                );
              })
            )}
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
