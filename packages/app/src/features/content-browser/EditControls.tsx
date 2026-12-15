import { useI18n } from "@spherse/i18n/react";
import { Button } from "../../components/ui/button";

export interface HeaderEditing {
  isDirty: boolean;
  isEditing: boolean;
  isEditable: boolean;
  disabled?: boolean;
  saving: boolean;
  onEnter: () => void;
  onCancel: () => void;
  onSave: () => void;
}

export function EditControls({
  editing,
  size = "sm",
}: {
  editing: HeaderEditing;
  size?: "sm" | "lg";
}) {
  const { t } = useI18n();
  if (editing.isEditing) {
    return (
      <>
        <Button variant="outline" size={size} onClick={editing.onCancel}>
          {t("common.cancel")}
        </Button>
        <Button size={size} onClick={editing.onSave} disabled={!editing.isDirty || editing.saving}>
          {editing.saving ? t("common.saving") : t("common.save")}
        </Button>
      </>
    );
  }
  if (!editing.isEditable) return null;
  return (
    <Button variant="outline" size={size} disabled={editing.disabled} onClick={editing.onEnter}>
      {t("common.edit")}
    </Button>
  );
}
