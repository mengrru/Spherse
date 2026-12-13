import { useEffect, useState } from "react";
import { RefreshCwIcon } from "lucide-react";
import { useI18n } from "@spherse/i18n/react";
import { useHostBridge } from "../../context/host-bridge-context";
import type { CloudAuthState, CloudCreditsState } from "../../lib/host-bridge";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import type { ProviderConfig } from "./types";
import {
  creditsProgressPercent,
  formatCreditsRemaining,
  formatCreditsTotal,
} from "./format-credits";

interface CloudProviderCardProps {
  config: ProviderConfig;
  onOpenAccountTab: () => void;
}

export function CloudProviderCard({ config, onOpenAccountTab }: CloudProviderCardProps) {
  const { t } = useI18n();
  const bridge = useHostBridge();
  const auth = bridge.auth;
  const [authState, setAuthState] = useState<CloudAuthState>({ status: "loading" });
  const [creditsState, setCreditsState] = useState<CloudCreditsState>(
    () => auth?.getCreditsState?.() ?? { status: "idle" },
  );

  useEffect(() => {
    if (!auth) return;
    let mounted = true;
    const unsubAuth = auth.onAuthStateChange((next) => {
      if (mounted) setAuthState(next);
    });
    const unsubCredits = auth.onCreditsStateChange?.((next) => {
      if (mounted) setCreditsState(next);
    });
    void auth.getAuthState().then((initial) => {
      if (!mounted) return;
      setAuthState(initial);
      if (initial.status === "signed-in") {
        void auth.refreshCredits?.();
      }
    });
    return () => {
      mounted = false;
      unsubAuth();
      unsubCredits?.();
    };
  }, [auth]);

  if (!auth) return null;

  const isSignedIn = authState.status === "signed-in";
  const balance = "balance" in creditsState ? creditsState.balance : undefined;
  const isLoadingCredits = creditsState.status === "loading";
  const isExhausted = Boolean(isSignedIn && balance && balance.balanceMicro <= 0);
  const progress = balance
    ? creditsProgressPercent(balance.balanceMicro, balance.initialGrantMicro)
    : 0;
  const modelNames = config.models.map((m) => m.name).join(", ");

  return (
    <div className="rounded-lg border border-border p-3" data-cloud-provider-card>
      <div className="mb-2 flex items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">{config.name}</span>
          {modelNames ? (
            <span className="text-xs text-muted-foreground">{modelNames}</span>
          ) : null}
        </div>
        {isSignedIn ? (
          isExhausted ? (
            <Badge variant="outline" className="border-destructive/40 text-destructive">
              {t("settings.provider.cloudExhaustedBadge")}
            </Badge>
          ) : (
            <Badge variant="secondary">{t("settings.provider.connected")}</Badge>
          )
        ) : (
          <Badge variant="outline">{t("settings.provider.cloudFreeCreditsBadge")}</Badge>
        )}
      </div>

      {!isSignedIn ? (
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            {t("settings.provider.cloudSignInHint")}
          </p>
          <Button
            type="button"
            size="sm"
            className="shrink-0"
            onClick={onOpenAccountTab}
          >
            {t("settings.provider.cloudSignInButton")}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              {t("settings.provider.cloudBalanceLabel")}
            </span>
            <div className="flex items-center gap-1.5">
              {balance ? (
                <span className="text-xs font-medium text-foreground">
                  {t("settings.provider.cloudBalanceValue", {
                    remaining: formatCreditsRemaining(balance.balanceMicro, balance.scale),
                    total: formatCreditsTotal(balance.initialGrantMicro, balance.scale),
                  })}
                </span>
              ) : creditsState.status === "error" ? (
                <span className="text-xs text-destructive">
                  {t("settings.provider.cloudBalanceError")}
                </span>
              ) : (
                <span className="text-xs text-muted-foreground">
                  {t("settings.provider.cloudBalanceLoading")}
                </span>
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t("settings.provider.cloudBalanceRefresh")}
                title={t("settings.provider.cloudBalanceRefresh")}
                disabled={isLoadingCredits}
                onClick={() => void auth.refreshCredits?.()}
              >
                <RefreshCwIcon
                  className={isLoadingCredits ? "size-3.5 animate-spin" : "size-3.5"}
                />
              </Button>
            </div>
          </div>

          {balance ? (
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className={
                  isExhausted
                    ? "h-full rounded-full bg-destructive transition-all"
                    : "h-full rounded-full bg-primary transition-all"
                }
                style={{ width: `${progress}%` }}
              />
            </div>
          ) : null}

          {isExhausted ? (
            <p className="text-xs text-destructive">
              {t("settings.provider.cloudExhaustedHint")}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
