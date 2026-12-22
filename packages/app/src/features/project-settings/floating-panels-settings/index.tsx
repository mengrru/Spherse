import { PlusIcon } from "lucide-react";
import { MAX_FLOATING_PANELS } from "@spherse/contracts";
import { useI18n } from "@spherse/i18n/react";
import type { ProjectRpcClient } from "../../../lib/rpc/typed";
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
import { FloatingPanelRow } from "./FloatingPanelRow";
import { HtmlPathInput } from "./HtmlPathInput";
import { useFloatingPanelsSettings } from "./use-floating-panels-settings";

export function FloatingPanelsSettingsDialog({
  projectId,
  rpc,
  open,
  onOpenChange,
}: {
  projectId: string;
  rpc: ProjectRpcClient;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const state = useFloatingPanelsSettings(projectId, rpc, open);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85dvh] flex-col overflow-hidden sm:max-w-[540px]">
        <DialogHeader className="shrink-0">
          <div className="flex items-center justify-between gap-2 pe-6">
            <DialogTitle>{t("floating-panels-settings.title")}</DialogTitle>
            <span className="rounded-md bg-muted px-2 py-0.5 text-2xs font-medium text-muted-foreground">
              {t("floating-panels-settings.count", {
                count: state.panels.length,
                max: MAX_FLOATING_PANELS,
              })}
            </span>
          </div>
        </DialogHeader>

        <div className="-mx-1 min-h-0 flex-1 space-y-4 overflow-y-auto px-1 py-0.5">
          <p className="text-sm text-muted-foreground">
            {t("floating-panels-settings.description", { max: MAX_FLOATING_PANELS })}
          </p>

          <FieldGroup>
            <div className="grid gap-2 sm:grid-cols-[1fr_10rem_auto] sm:items-end">
              <Field>
                <FieldLabel>{t("floating-panels-settings.pathLabel")}</FieldLabel>
                <HtmlPathInput
                  value={state.newPath}
                  onChange={state.setNewPath}
                  onSubmit={() => void state.handleAdd()}
                  fileTree={state.fileTree}
                  excludePaths={state.existingPaths}
                  placeholder={t("floating-panels-settings.pathPlaceholder")}
                  ariaLabel={t("floating-panels-settings.pathLabel")}
                  disabled={state.formDisabled}
                />
              </Field>
              <Field>
                <FieldLabel>{t("floating-panels-settings.nameLabel")}</FieldLabel>
                <Input
                  value={state.newName}
                  onChange={(e) => state.setNewName(e.target.value)}
                  placeholder={t("floating-panels-settings.namePlaceholder")}
                  aria-label={t("floating-panels-settings.nameLabel")}
                  disabled={state.formDisabled}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void state.handleAdd();
                    }
                  }}
                />
              </Field>
              <Button
                type="button"
                disabled={state.formDisabled || !state.newPath.trim()}
                onClick={() => void state.handleAdd()}
              >
                <PlusIcon className="size-3.5" />
                {t("floating-panels-settings.add")}
              </Button>
            </div>
          </FieldGroup>

          {state.limitReached && (
            <p className="text-xs text-warning">
              {t("floating-panels-settings.limitReached", { max: MAX_FLOATING_PANELS })}
            </p>
          )}

          <div className="max-h-72 space-y-2 overflow-y-auto pe-0.5">
            {state.isPending ? (
              <div className="rounded-md border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
                {t("common.loading")}
              </div>
            ) : state.isError ? (
              <div className="rounded-md border border-destructive/30 bg-destructive/5 py-6 text-center text-xs text-destructive">
                {t("floating-panels-settings.loadFailed", { message: state.errorMessage })}
              </div>
            ) : state.panels.length === 0 ? (
              <div className="rounded-md border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
                {t("floating-panels-settings.empty")}
              </div>
            ) : (
              state.panels.map((panel) => {
                const otherPaths = new Set(
                  state.panels.filter((other) => other.id !== panel.id).map((other) => other.path),
                );
                return (
                  <FloatingPanelRow
                    key={panel.id}
                    panel={panel}
                    fileTree={state.fileTree}
                    otherPaths={otherPaths}
                    busy={state.busy}
                    onToggleHidden={(p) => void state.handleToggleHidden(p)}
                    onSaveEdit={state.handleSaveEdit}
                    onResetLayout={state.handleResetLayout}
                    onDelete={(p) => void state.handleDelete(p)}
                  />
                );
              })
            )}
          </div>
        </div>

        <DialogFooter className="shrink-0">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
