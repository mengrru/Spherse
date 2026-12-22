import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useI18n } from "@spherse/i18n/react";
import { normalizeWelcomePagePath } from "../../../lib/project-page-paths";
import type { ProjectRpcClient } from "../../../lib/rpc/typed";
import { Button } from "../../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../../components/ui/dialog";
import { Input } from "../../../components/ui/input";
import { Field, FieldGroup, FieldLabel } from "../../../components/ui/field";
import { updateWelcomePageSettings } from "../../../queries/welcome-page";

export function WelcomePageSettingsDialog({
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
  const [path, setPath] = useState("");
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [_loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const { t } = useI18n();

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    rpc
      .call("settings.getWelcomePage")
      .then((settings) => {
        setSavedPath(settings.path);
        setPath(settings.path ?? "");
      })
      .catch((err: unknown) =>
        toast.error(t("welcome-page-settings.loadFailed", { message: (err as Error).message })),
      )
      .finally(() => setLoading(false));
  }, [rpc, open, t]);

  const handleSave = async () => {
    const trimmed = path.trim();
    const valueToSave = trimmed === "" ? null : trimmed;

    if (valueToSave !== null) {
      const normalized = normalizeWelcomePagePath(valueToSave);
      if (!normalized) {
        toast.error(t("welcome-page-settings.invalidPath"));
        return;
      }
    }

    setSaving(true);
    try {
      const result = await updateWelcomePageSettings(projectId, rpc, valueToSave);
      setSavedPath(result.path);
      toast.success(t("welcome-page-settings.saved"));
      onOpenChange(false);
    } catch (err) {
      toast.error(t("welcome-page-settings.saveFailed", { message: (err as Error).message }));
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    setSaving(true);
    try {
      const result = await updateWelcomePageSettings(projectId, rpc, null);
      setSavedPath(result.path);
      setPath("");
      toast.success(t("welcome-page-settings.saved"));
      onOpenChange(false);
    } catch (err) {
      toast.error(t("welcome-page-settings.saveFailed", { message: (err as Error).message }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>{t("welcome-page-settings.title")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            {t("welcome-page-settings.description")}
          </p>
          <FieldGroup>
            <Field>
              <FieldLabel>{t("welcome-page-settings.pathLabel")}</FieldLabel>
              <Input
                value={path}
                onChange={(e) => setPath(e.target.value)}
                placeholder={t("welcome-page-settings.pathPlaceholder")}
              />
            </Field>
          </FieldGroup>
        </div>
        <DialogFooter>
          {savedPath && (
            <Button type="button" variant="outline" onClick={handleClear} disabled={saving} className="mr-auto">
              {t("welcome-page-settings.clear")}
            </Button>
          )}
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="button" onClick={handleSave} disabled={saving}>
            {saving ? t("common.saving") : t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
