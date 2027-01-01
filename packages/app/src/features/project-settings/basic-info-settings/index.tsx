import { useEffect, useRef, useState } from "react";
import { CopyIcon, FolderOpenIcon } from "lucide-react";
import { toast } from "sonner";
import { MAX_PROJECT_NAME_LENGTH } from "@spherse/contracts";
import { useI18n } from "@spherse/i18n/react";
import { useHostBridge } from "../../../context/host-bridge-context";
import { validateProjectName } from "../../../lib/project-name";
import type { ProjectRpcClient } from "../../../lib/rpc/typed";
import { useFeature } from "../../../lib/use-feature";
import { cn } from "../../../lib/utils";
import { updateBasicInfoSettings, useBasicInfoSettings } from "../../../queries/basic-info";
import { useAppStore } from "../../../stores/app-store";
import { Button } from "../../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../../components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";

export function BasicInfoSettingsDialog({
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
  const bridge = useHostBridge();
  const openProjectFolderEnabled = useFeature("open-project-folder");
  const storeProject = useAppStore((s) => s.projects.get(projectId));
  const openProjectFolder = useAppStore((s) => s.openProjectFolder);
  const { data, isPending, error } = useBasicInfoSettings(projectId, rpc, open);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const tRef = useRef(t);

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useEffect(() => {
    if (error) {
      toast.error(tRef.current("basic-info-settings.loadFailed", { message: error.message }));
    }
  }, [error]);

  useEffect(() => {
    if (open) setDraft(null);
  }, [open, projectId]);

  useEffect(() => {
    if (open && !isPending) {
      inputRef.current?.focus();
    }
  }, [open, isPending]);

  const savedName = data?.name ?? storeProject?.name ?? "";
  const value = draft ?? savedName;
  const validation = validateProjectName(value);
  const isDirty = draft !== null && (validation.ok ? validation.value !== savedName : true);
  const showError = draft !== null && !validation.ok;

  const errorMessage = !validation.ok
    ? validation.error === "empty"
      ? t("basic-info-settings.nameEmpty")
      : validation.error === "too_long"
        ? t("basic-info-settings.nameTooLong", { max: MAX_PROJECT_NAME_LENGTH })
        : t("basic-info-settings.nameInvalidChars")
    : null;

  const canSave = !saving && !isPending && validation.ok && validation.value !== savedName;

  const handleSave = async () => {
    if (!canSave || !validation.ok) return;
    setSaving(true);
    try {
      await updateBasicInfoSettings(projectId, rpc, validation.value);
      toast.success(t("basic-info-settings.saved"));
      onOpenChange(false);
    } catch (err) {
      toast.error(t("basic-info-settings.saveFailed", { message: (err as Error).message }));
    } finally {
      setSaving(false);
    }
  };

  const handleCopyPath = async () => {
    const projectPath = storeProject?.path;
    if (!projectPath) return;
    if (!navigator.clipboard?.writeText) {
      toast.error(t("basic-info-settings.copyPathFailed"));
      return;
    }
    try {
      await navigator.clipboard.writeText(projectPath);
      toast.success(t("basic-info-settings.pathCopied"));
    } catch {
      toast.error(t("basic-info-settings.copyPathFailed"));
    }
  };

  const showLocation = openProjectFolderEnabled && Boolean(storeProject?.path);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>{t("basic-info-settings.title")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            {t("basic-info-settings.description")}
          </p>
          <FieldGroup>
            <Field data-invalid={showError ? "true" : undefined}>
              <div className="flex items-center justify-between gap-2">
                <FieldLabel htmlFor="basic-info-space-name">
                  {t("basic-info-settings.nameLabel")}
                </FieldLabel>
                <span
                  className={cn(
                    "text-2xs tabular-nums",
                    validation.length > MAX_PROJECT_NAME_LENGTH
                      ? "text-destructive"
                      : "text-muted-foreground",
                  )}
                >
                  {t("basic-info-settings.nameCount", {
                    count: validation.length,
                    max: MAX_PROJECT_NAME_LENGTH,
                  })}
                </span>
              </div>
              <Input
                ref={inputRef}
                id="basic-info-space-name"
                value={value}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={t("basic-info-settings.namePlaceholder")}
                disabled={saving || isPending}
                aria-invalid={showError || undefined}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSave();
                  }
                }}
              />
              {showError && errorMessage && <FieldError>{errorMessage}</FieldError>}
              {showLocation && (
                <FieldDescription>{t("basic-info-settings.nameHint")}</FieldDescription>
              )}
            </Field>
            {showLocation && storeProject?.path && (
              <Field>
                <FieldLabel>{t("basic-info-settings.locationLabel")}</FieldLabel>
                <div className="flex items-center gap-1.5">
                  <div
                    data-basic-info-location
                    className="min-w-0 flex-1 select-all break-all rounded-md border border-border bg-muted/40 px-2.5 py-1.5 font-mono text-xs text-muted-foreground"
                  >
                    {storeProject.path}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    onClick={() => void handleCopyPath()}
                    title={t("basic-info-settings.copyPath")}
                    aria-label={t("basic-info-settings.copyPath")}
                  >
                    <CopyIcon className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    onClick={() => void openProjectFolder(bridge, projectId).catch(() => undefined)}
                    title={t("basic-info-settings.openFolder")}
                    aria-label={t("basic-info-settings.openFolder")}
                  >
                    <FolderOpenIcon className="size-3.5" />
                  </Button>
                </div>
              </Field>
            )}
          </FieldGroup>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="button" onClick={() => void handleSave()} disabled={!canSave || !isDirty}>
            {saving ? t("common.saving") : t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
