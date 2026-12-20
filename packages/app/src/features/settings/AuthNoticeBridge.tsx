import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useI18n } from "@spherse/i18n/react";
import { useHostBridge } from "../../context/host-bridge-context";
import { useFeature } from "../../lib/use-feature";
import { useSettingsStore } from "../../stores/settings-store";
import { useAppUiStore } from "../../stores/app-ui-store";

export function AuthNoticeBridge() {
  const bridge = useHostBridge();
  const cloudAuthEnabled = useFeature("cloud-auth");
  const prefsLoaded = useSettingsStore((s) => s.loaded);
  const { t } = useI18n();
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useEffect(() => {
    if (!cloudAuthEnabled || !bridge.auth || !prefsLoaded) return;
    const auth = bridge.auth;
    const notice = auth.consumeCallbackNotice();
    if (!notice) return;

    if (notice.kind === "error") {
      if (notice.code === "cancelled") {
        toast.info(tRef.current("settings.account.cancelled"));
      } else if (notice.code === "session_expired") {
        toast.error(tRef.current("settings.account.sessionExpired"));
      } else if (notice.code === "upstream_timeout") {
        toast.error(tRef.current("settings.account.oauthTimeout"));
      } else {
        toast.error(tRef.current("settings.account.oauthFailed"));
      }
      return;
    }

    let cancelled = false;
    void auth.refreshAuthState().then((state) => {
      if (cancelled) return;
      if (state.status === "signed-in") {
        toast.success(tRef.current("settings.account.signInSuccess"));
        useAppUiStore.getState().openSettings("account");
      } else if (state.status === "signed-out") {
        toast.error(tRef.current("settings.account.cookieBlocked"));
      } else if (state.status === "error") {
        toast.error(
          tRef.current(
            state.code === "timeout"
              ? "settings.account.signInVerifyTimeout"
              : "settings.account.signInVerifyFailed",
          ),
        );
      }
    });

    return () => {
      cancelled = true;
    };
  }, [bridge, cloudAuthEnabled, prefsLoaded]);

  return null;
}
