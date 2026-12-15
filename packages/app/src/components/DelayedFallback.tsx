import { useI18n } from "@spherse/i18n/react";
import { useDelayedLoading } from "../hooks/use-delayed-loading";

export function DelayedFallback({ delayMs }: { delayMs?: number }) {
  const { t } = useI18n();
  const visible = useDelayedLoading(true, delayMs);

  if (!visible) return null;

  return (
    <div className="flex h-full flex-1 items-center justify-center text-sm text-muted-foreground animate-[sp-fade-in_130ms_ease-out_both] motion-reduce:animate-none">
      {t("common.loading")}
    </div>
  );
}
