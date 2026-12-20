import { RefreshCwIcon } from "lucide-react";
import { useI18n } from "@spherse/i18n/react";
import { Button } from "./ui/button";

export interface StartupRecoveryViewProps {
  readonly errorKind: "timeout" | "failed";
  readonly retrying: boolean;
  readonly onRetry: () => void;
  readonly onReload: () => void;
}

export function StartupRecoveryView({
  errorKind,
  retrying,
  onRetry,
  onReload,
}: StartupRecoveryViewProps) {
  const { t } = useI18n();
  const isTimeout = errorKind === "timeout";

  return (
    <div
      className="flex h-full flex-1 flex-col items-center justify-center bg-background px-6 text-foreground"
      role="alert"
    >
      <div className="w-full max-w-sm text-center">
        <h1 className="mb-3 text-xl font-semibold">
          {t(isTimeout ? "app.startup.timeoutTitle" : "app.startup.failedTitle")}
        </h1>
        <p className="mb-6 text-sm text-muted-foreground">
          {t(isTimeout ? "app.startup.timeoutDesc" : "app.startup.failedDesc")}
        </p>
        <div className="flex justify-center gap-3">
          <Button disabled={retrying} onClick={onRetry}>
            <RefreshCwIcon className={retrying ? "size-4 animate-spin" : "size-4"} />
            {t(retrying ? "app.startup.retrying" : "app.startup.retry")}
          </Button>
          <Button variant="outline" disabled={retrying} onClick={onReload}>
            {t("app.startup.reload")}
          </Button>
        </div>
      </div>
    </div>
  );
}
