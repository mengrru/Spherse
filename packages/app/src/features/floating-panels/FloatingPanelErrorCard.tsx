import { useI18n } from "@spherse/i18n/react";
import { Button } from "../../components/ui/button";

interface FloatingPanelErrorCardProps {
  path: string;
  hiding: boolean;
  onRetry: () => void;
  onHide: () => void;
}

export function FloatingPanelErrorCard({
  path,
  hiding,
  onRetry,
  onHide,
}: FloatingPanelErrorCardProps) {
  const { t } = useI18n();
  return (
    <div
      data-floating-panel-error
      className="flex h-full w-full flex-col items-center justify-center gap-2 rounded-md border border-border bg-background/95 p-3 text-center text-xs text-muted-foreground shadow-sm"
    >
      <p className="font-medium text-foreground">{t("floating-panel.loadFailed")}</p>
      <p className="max-w-full truncate text-2xs">{path}</p>
      <div className="flex items-center gap-1.5">
        <Button type="button" size="xs" variant="outline" onClick={onRetry}>
          {t("floating-panel.retry")}
        </Button>
        <Button type="button" size="xs" variant="ghost" disabled={hiding} onClick={onHide}>
          {t("floating-panel.hide")}
        </Button>
      </div>
    </div>
  );
}
