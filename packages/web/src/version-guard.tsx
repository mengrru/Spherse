import { createRoot, type Root } from "react-dom/client";
import { toast } from "sonner";
import {
  compareAppVersion,
  isWebOutdated,
  type AppVersionCompatibility,
} from "@spherse/app/version-compat";
import { clearStaticCacheAndReload } from "@spherse/app/pwa-update";
import { DEFAULT_LOCALE, translate } from "@spherse/i18n";
import { useSettingsStore } from "@spherse/app/stores/settings";
import { readWebConnection } from "./host-bridge-web";
import { VersionBlockOverlay } from "./version-block-overlay";

declare const __SPHERSE_WEB_VERSION__: string;

function currentLocale() {
  return useSettingsStore.getState().locale ?? DEFAULT_LOCALE;
}

let overlayHost: HTMLDivElement | null = null;
let overlayRoot: Root | null = null;
let overlayDismissed = false;
let pendingOnDismiss: (() => void) | null = null;
let lastNotified: AppVersionCompatibility | null = null;
let guardGeneration = 0;
let activeController: AbortController | null = null;

const PATCH_UPDATE_TOAST_DURATION_MS = 10_000;

function dismissVersionBlock(): void {
  overlayDismissed = true;
  overlayRoot?.unmount();
  overlayHost?.remove();
  overlayHost = null;
  overlayRoot = null;
  const callback = pendingOnDismiss;
  pendingOnDismiss = null;
  callback?.();
}

function mountVersionBlock(appVersion: string, onDismiss?: () => void): void {
  if (overlayDismissed) return;
  if (overlayHost) {
    if (onDismiss) pendingOnDismiss = onDismiss;
    return;
  }
  pendingOnDismiss = onDismiss ?? null;
  overlayHost = document.createElement("div");
  overlayHost.dataset.spherseVersionBlock = "";
  document.body.appendChild(overlayHost);
  overlayRoot = createRoot(overlayHost);
  overlayRoot.render(
    <VersionBlockOverlay appVersion={appVersion} onDismiss={dismissVersionBlock} />,
  );
}

export function resetWebVersionGuard(): void {
  guardGeneration += 1;
  activeController?.abort();
  activeController = null;
  overlayRoot?.unmount();
  overlayHost?.remove();
  overlayHost = null;
  overlayRoot = null;
  overlayDismissed = false;
  pendingOnDismiss = null;
  lastNotified = null;
}

export async function runWebVersionGuard(
  onDismiss?: () => void,
  overrideConn?: { baseUrl: string; token?: string },
): Promise<AppVersionCompatibility> {
  const conn = overrideConn ?? readWebConnection();
  if (!conn?.baseUrl) return "ok";

  const generation = ++guardGeneration;
  activeController?.abort();
  const controller = new AbortController();
  activeController = controller;
  const timeout = setTimeout(() => controller.abort(), 10_000);

  let body: { appVersion?: string | null };
  try {
    const base = conn.baseUrl.replace(/\/+$/, "");
    const headers: Record<string, string> = { Accept: "application/json" };
    if (conn.token) headers.Authorization = `Bearer ${conn.token}`;
    const res = await fetch(`${base}/api/connection/info`, {
      headers,
      signal: controller.signal,
    });
    if (!res.ok) return "ok";
    body = (await res.json()) as { appVersion?: string | null };
  } catch {
    return "ok";
  } finally {
    clearTimeout(timeout);
    if (activeController === controller) {
      activeController = null;
    }
  }

  if (generation !== guardGeneration) return "ok";

  const appVersion = body.appVersion ?? null;
  const result = compareAppVersion(appVersion, __SPHERSE_WEB_VERSION__);
  if (result === "incompatible") {
    if (overlayDismissed) return "ok";
    mountVersionBlock(appVersion ?? "", onDismiss);
    return result;
  }
  if (result === lastNotified) return result;
  lastNotified = result;
  if (result === "patch-mismatch") {
    const locale = currentLocale();
    toast.warning(
      translate(locale, "web-version.patchWarning", {
        appVersion: appVersion ?? "",
        webVersion: __SPHERSE_WEB_VERSION__,
      }),
      isWebOutdated(appVersion, __SPHERSE_WEB_VERSION__)
        ? {
            duration: PATCH_UPDATE_TOAST_DURATION_MS,
            action: {
              label: translate(locale, "web-version.updateNow"),
              onClick: () => void clearStaticCacheAndReload(),
            },
          }
        : undefined,
    );
  } else if (result === "unknown") {
    toast.warning(translate(currentLocale(), "web-version.unknownWarning"));
  }
  return result;
}
