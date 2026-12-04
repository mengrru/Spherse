import { existsSync } from "node:fs";
import { createNodeModelSettingsStore } from "@spherse/server";
import type { CustomProviderDef, ModelGroupSettings } from "@spherse/core";
import type { ModelSettingsRequest } from "@spherse/contracts";
import type { ThemeMode } from "@spherse/app/host-bridge";
import { settingsStore, getModelSettingsPath, getHostPrefs, applyThemeSource, defaultCloseToTray } from "./settings.js";

interface LegacySettings {
  locale?: string;
  models?: { text?: ModelGroupSettings; image?: ModelGroupSettings };
  customProviders?: CustomProviderDef[];
  debugToolsEnabled?: boolean;
  tabsEnabled?: boolean;
  closeToTray?: boolean;
  theme?: string;
  mobileAccess?: { enabled?: boolean; token?: string; mode?: "quick" | "manual"; publicDomain?: string };
}

function normalizeTheme(raw: string | undefined): ThemeMode {
  return raw === "light" || raw === "dark" ? raw : "system";
}

async function seedModelSettings(legacy: LegacySettings): Promise<void> {
  const filePath = getModelSettingsPath();
  if (existsSync(filePath)) return;
  const request: ModelSettingsRequest = {
    models: {
      text: {
        defaultModel: legacy.models?.text?.defaultModel ?? "",
        providers: legacy.models?.text?.providers ?? {},
        sampling: legacy.models?.text?.sampling,
        thinkingLevel: legacy.models?.text?.thinkingLevel,
      },
      image: {
        defaultModel: legacy.models?.image?.defaultModel ?? "",
        providers: legacy.models?.image?.providers ?? {},
      },
    },
    customProviders: legacy.customProviders ?? [],
  };
  await createNodeModelSettingsStore({ filePath }).applyUpdate(request);
}

async function splitLegacySettings(legacy: LegacySettings): Promise<boolean> {
  try {
    if (!settingsStore.get("serverToken") && legacy.mobileAccess?.token) {
      settingsStore.set("serverToken", legacy.mobileAccess.token);
    }
    await seedModelSettings(legacy);
    if (!settingsStore.get("hostPrefs")) {
      settingsStore.set("hostPrefs", {
        locale: legacy.locale ?? "zh-CN",
        theme: normalizeTheme(legacy.theme),
        tabsEnabled: legacy.tabsEnabled ?? true,
        debugToolsEnabled: legacy.debugToolsEnabled ?? false,
        closeToTray: legacy.closeToTray ?? defaultCloseToTray(),
      });
    }
    if (!settingsStore.get("mobileAccess") && legacy.mobileAccess) {
      settingsStore.set("mobileAccess", {
        enabled: legacy.mobileAccess.enabled ?? false,
        mode: legacy.mobileAccess.mode ?? "quick",
        publicDomain: legacy.mobileAccess.publicDomain,
      });
    }
    return true;
  } catch (err) {
    console.error("[main] legacy settings migration failed, keeping the legacy settings for a later retry:", err);
    return false;
  }
}

export async function migrateLegacySettings(): Promise<void> {
  const legacy = settingsStore.get("settings") as LegacySettings | undefined;
  if (legacy && (await splitLegacySettings(legacy))) {
    settingsStore.delete("settings");
  }
  applyThemeSource(getHostPrefs().theme);
}
