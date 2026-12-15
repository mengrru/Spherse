import { useSettingsStore } from "../../stores/settings-store";

export function useTabsEnabled(): boolean {
  return useSettingsStore((s) => s.loaded && s.tabsEnabled);
}

export function useTabsDisabled(): boolean {
  return useSettingsStore((s) => s.loaded && !s.tabsEnabled);
}
