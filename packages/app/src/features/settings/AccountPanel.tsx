import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useI18n } from "@spherse/i18n/react";
import { LogOutIcon, RefreshCwIcon, UserIcon } from "lucide-react";
import { useHostBridge } from "../../context/host-bridge-context";
import type { CloudAuthState, CloudAuthUser, CloudCreditsState } from "../../lib/host-bridge";
import { Button } from "../../components/ui/button";
import { SectionTitle } from "./SectionTitle";
import { formatCreditsRemaining, formatCreditsTotal } from "./format-credits";

const SIGN_IN_SLOW_HINT_MS = 10_000;

function formatProviderLabel(provider: string): string {
  if (provider.toLowerCase() === "github") return "GitHub";
  return provider;
}

function userInitial(user: CloudAuthUser): string {
  const source = user.displayName ?? user.email ?? "";
  const trimmed = source.trim();
  if (!trimmed) return "";
  return trimmed.slice(0, 1).toUpperCase();
}

function AccountAvatar({ user }: { user: CloudAuthUser }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showImage = Boolean(user.avatarUrl) && failedUrl !== user.avatarUrl;
  const initial = userInitial(user);

  if (showImage && user.avatarUrl) {
    return (
      <img
        src={user.avatarUrl}
        alt={user.displayName ?? user.email ?? ""}
        referrerPolicy="no-referrer"
        onError={() => setFailedUrl(user.avatarUrl)}
        className="size-10 shrink-0 rounded-full border border-border object-cover"
      />
    );
  }

  return (
    <div className="flex size-10 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-sm font-medium text-muted-foreground">
      {initial || <UserIcon className="size-4" />}
    </div>
  );
}

export function AccountPanel() {
  const { t } = useI18n();
  const bridge = useHostBridge();
  const auth = bridge.auth;
  const [state, setState] = useState<CloudAuthState>({ status: "loading" });
  const [creditsState, setCreditsState] = useState<CloudCreditsState>(
    () => auth?.getCreditsState?.() ?? { status: "idle" },
  );
  const [busy, setBusy] = useState<null | "signing-in" | "signing-out" | "retrying">(null);
  const [signInSlow, setSignInSlow] = useState(false);
  const hadPageHideRef = useRef(false);

  useEffect(() => {
    if (!auth) return;
    let mounted = true;
    const unsubscribe = auth.onAuthStateChange((next) => {
      if (mounted) setState(next);
    });
    const unsubCredits = auth.onCreditsStateChange?.((next) => {
      if (mounted) setCreditsState(next);
    });
    void auth.getAuthState().then((initial) => {
      if (!mounted) return;
      setState(initial);
      if (initial.status === "signed-in") {
        void auth.refreshCredits?.();
      }
    });
    return () => {
      mounted = false;
      unsubscribe();
      unsubCredits?.();
    };
  }, [auth]);

  useEffect(() => {
    const handlePageHide = () => {
      hadPageHideRef.current = true;
    };
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted || hadPageHideRef.current) {
        hadPageHideRef.current = false;
        setBusy(null);
        setSignInSlow(false);
      }
    };
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, []);

  useEffect(() => {
    if (busy !== "signing-in") {
      setSignInSlow(false);
      return;
    }
    const timer = setTimeout(() => {
      setSignInSlow(true);
    }, SIGN_IN_SLOW_HINT_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [busy]);

  if (!auth) return null;

  const handleGitHubSignIn = () => {
    if (busy !== null) return;
    hadPageHideRef.current = false;
    setSignInSlow(false);
    setBusy("signing-in");
    auth.signInWithOAuth("github");
  };

  const handleCancelSignIn = () => {
    auth.cancelOAuthSignIn?.();
    setBusy(null);
    setSignInSlow(false);
  };

  const handleSignOut = async () => {
    if (busy !== null) return;
    setBusy("signing-out");
    try {
      await auth.signOut();
    } catch (err) {
      const isTimeout = (err as { name?: unknown } | null)?.name === "TimeoutError";
      toast.error(
        t(isTimeout ? "settings.account.signOutTimeout" : "settings.account.signOutFailed"),
      );
    } finally {
      setBusy(null);
    }
  };

  const handleRetry = async () => {
    if (busy !== null) return;
    setBusy("retrying");
    try {
      const next = await auth.refreshAuthState();
      setState(next);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <SectionTitle>{t("settings.account.title")}</SectionTitle>

      {state.status === "loading" && (
        <p className="text-sm text-muted-foreground">{t("settings.account.loading")}</p>
      )}

      {state.status === "signed-out" && (
        <div className="flex flex-col gap-4 rounded-md border border-border bg-card p-4">
          <p className="text-sm text-muted-foreground">{t("settings.account.signedOutDesc")}</p>
          {auth.providers.includes("github") && (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={handleGitHubSignIn} disabled={busy !== null}>
                  {busy === "signing-in"
                    ? t("settings.account.redirecting")
                    : t("settings.account.signInGitHub")}
                </Button>
                {busy === "signing-in" && signInSlow && (
                  <Button variant="outline" size="sm" onClick={handleCancelSignIn}>
                    {t("settings.account.cancelSignIn")}
                  </Button>
                )}
              </div>
              {busy === "signing-in" && signInSlow && (
                <p className="text-xs text-muted-foreground" role="status">
                  {t("settings.account.signInSlowHint")}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {state.status === "signed-in" && (
        <div className="flex flex-col gap-4 rounded-md border border-border bg-card p-4">
          <div className="flex items-center gap-3">
            <AccountAvatar user={state.user} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-foreground">
                {state.user.displayName ?? state.user.email ?? t("settings.account.unnamedUser")}
              </p>
              {state.user.email && state.user.displayName && state.user.email !== state.user.displayName && (
                <p className="truncate text-xs text-muted-foreground">{state.user.email}</p>
              )}
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t("settings.account.signedInVia", {
                  provider: formatProviderLabel(state.user.provider),
                })}
              </p>
            </div>
          </div>
          {"balance" in creditsState && creditsState.balance ? (
            <div className="flex items-center justify-between rounded-md bg-muted/50 px-3 py-2 text-xs">
              <span className="text-muted-foreground">
                {t("settings.provider.cloudBalanceLabel")}
              </span>
              <span className="font-medium text-foreground">
                {t("settings.provider.cloudBalanceValue", {
                  remaining: formatCreditsRemaining(
                    creditsState.balance.balanceMicro,
                    creditsState.balance.scale,
                  ),
                  total: formatCreditsTotal(
                    creditsState.balance.initialGrantMicro,
                    creditsState.balance.scale,
                  ),
                })}
              </span>
            </div>
          ) : null}
          <div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleSignOut()}
              disabled={busy !== null}
            >
              <LogOutIcon className="size-3.5" />
              {busy === "signing-out"
                ? t("settings.account.signingOut")
                : t("settings.account.signOut")}
            </Button>
          </div>
        </div>
      )}

      {state.status === "error" && (
        <div className="flex flex-col gap-3 rounded-md border border-destructive/40 bg-destructive/10 p-4">
          <p className="text-sm text-destructive">
            {state.code === "timeout"
              ? t("settings.account.errorTimeout")
              : state.code === "network"
                ? t("settings.account.errorNetwork")
                : t("settings.account.errorServer")}
          </p>
          <div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleRetry()}
              disabled={busy !== null}
            >
              <RefreshCwIcon className="size-3.5" />
              {t("settings.account.retry")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
