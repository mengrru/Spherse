import { useI18n } from "@spherse/i18n/react";
import { Button } from "@spherse/app/ui/button";

export function ConfirmDeepLinkPanel({
  baseUrl,
  currentBaseUrl,
  submitting,
  onConfirm,
  onCancel,
}: {
  baseUrl: string;
  currentBaseUrl: string | null;
  submitting: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const willReplace = Boolean(currentBaseUrl && currentBaseUrl !== baseUrl);

  return (
    <div className="flex w-full max-w-sm flex-col gap-4 rounded-lg border border-border bg-card p-5 text-card-foreground">
      <div className="flex flex-col gap-1.5">
        <h2 className="text-base font-semibold">{t("mobile-connect.confirmTitle")}</h2>
        <p className="text-sm text-muted-foreground">{t("mobile-connect.confirmDescription")}</p>
      </div>
      <div className="rounded-md border border-border bg-muted px-3 py-2 font-mono text-sm break-all text-foreground">
        {baseUrl}
      </div>
      {willReplace && currentBaseUrl && (
        <p className="text-xs text-warning">
          {t("mobile-connect.confirmReplaceNotice", { currentBaseUrl })}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="button" variant="outline" className="flex-1" onClick={onCancel} disabled={submitting}>
          {t("common.cancel")}
        </Button>
        <Button type="button" className="flex-1" onClick={onConfirm} disabled={submitting}>
          {t("mobile-connect.confirmConnect")}
        </Button>
      </div>
    </div>
  );
}
