import { useState } from "react";
import {
  CheckIcon,
  EyeIcon,
  EyeOffIcon,
  PencilIcon,
  RotateCcwIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useI18n } from "@spherse/i18n/react";
import type { FloatingPanelConfig } from "../../../lib/types";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { cn } from "../../../lib/utils";
import { HtmlPathInput } from "./HtmlPathInput";

interface FloatingPanelRowProps {
  panel: FloatingPanelConfig;
  fileTree: readonly string[];
  otherPaths: ReadonlySet<string>;
  busy: boolean;
  onToggleHidden: (panel: FloatingPanelConfig) => void;
  onSaveEdit: (
    panel: FloatingPanelConfig,
    draft: { path: string; name: string },
  ) => Promise<boolean>;
  onResetLayout: (panel: FloatingPanelConfig) => void;
  onDelete: (panel: FloatingPanelConfig) => void;
}

export function FloatingPanelRow({
  panel,
  fileTree,
  otherPaths,
  busy,
  onToggleHidden,
  onSaveEdit,
  onResetLayout,
  onDelete,
}: FloatingPanelRowProps) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [draftPath, setDraftPath] = useState(panel.path);
  const [draftName, setDraftName] = useState(panel.name ?? "");

  const displayName = panel.name?.trim() || panel.path.split("/").pop() || panel.path;
  const hidden = panel.hidden === true;

  const startEdit = () => {
    setDraftPath(panel.path);
    setDraftName(panel.name ?? "");
    setEditing(true);
  };

  const commitEdit = async () => {
    const ok = await onSaveEdit(panel, { path: draftPath, name: draftName });
    if (ok) setEditing(false);
  };

  if (editing) {
    return (
      <div className="space-y-2 rounded-md border border-border bg-muted/30 p-2.5">
        <div className="grid gap-2 sm:grid-cols-2">
          <HtmlPathInput
            value={draftPath}
            onChange={setDraftPath}
            onSubmit={() => void commitEdit()}
            fileTree={fileTree}
            excludePaths={otherPaths}
            placeholder={t("floating-panels-settings.pathPlaceholder")}
            ariaLabel={t("floating-panels-settings.pathLabel")}
            disabled={busy}
          />
          <Input
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            placeholder={t("floating-panels-settings.namePlaceholder")}
            aria-label={t("floating-panels-settings.nameLabel")}
            disabled={busy}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void commitEdit();
              }
            }}
          />
        </div>
        <div className="flex items-center justify-end gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => setEditing(false)}
          >
            <XIcon className="size-3.5" />
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            size="xs"
            disabled={busy}
            onClick={() => void commitEdit()}
          >
            <CheckIcon className="size-3.5" />
            {t("common.save")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-md border border-border px-2.5 py-2",
        hidden && "opacity-70",
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-xs font-medium text-foreground">{displayName}</span>
          {hidden && (
            <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground">
              {t("floating-panels-settings.hidden")}
            </span>
          )}
        </div>
        <p className="truncate text-2xs text-muted-foreground">{panel.path}</p>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          disabled={busy}
          aria-label={hidden ? t("floating-panels-settings.show") : t("floating-panels-settings.hide")}
          title={hidden ? t("floating-panels-settings.show") : t("floating-panels-settings.hide")}
          onClick={() => onToggleHidden(panel)}
        >
          {hidden ? <EyeOffIcon className="size-3.5" /> : <EyeIcon className="size-3.5" />}
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          disabled={busy}
          aria-label={t("floating-panels-settings.edit")}
          title={t("floating-panels-settings.edit")}
          onClick={startEdit}
        >
          <PencilIcon className="size-3.5" />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          disabled={busy}
          aria-label={t("floating-panels-settings.resetPosition")}
          title={t("floating-panels-settings.resetPosition")}
          onClick={() => onResetLayout(panel)}
        >
          <RotateCcwIcon className="size-3.5" />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          disabled={busy}
          aria-label={t("floating-panels-settings.delete")}
          title={t("floating-panels-settings.delete")}
          className="text-destructive hover:text-destructive"
          onClick={() => onDelete(panel)}
        >
          <Trash2Icon className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}
