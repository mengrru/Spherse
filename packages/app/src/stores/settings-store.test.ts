import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HostBridge } from "../lib/host-bridge";
import { useSettingsStore } from "./settings-store";

function createBridge(overrides: {
  general?: { locale: string; tabsEnabled?: boolean; theme?: "light" | "dark" | "system" };
  desktop?: { debugToolsEnabled: boolean; closeToTray: boolean } | null;
} = {}): HostBridge {
  const defaultDesktop = { debugToolsEnabled: false, closeToTray: true };
  return {
    surface: "desktop",
    getServerBaseUrl: vi.fn(async () => "http://localhost:5173"),
    getAppVersion: vi.fn(async () => "0.0.0-test"),
    prefs: {
      getPrefs: vi.fn(async () => ({
        locale: overrides.general?.locale ?? "zh-CN",
        tabsEnabled: overrides.general?.tabsEnabled ?? true,
        ...(overrides.general?.theme !== undefined ? { theme: overrides.general.theme } : {}),
      })),
      savePrefs: vi.fn(async () => true),
    },
    project: {
      restoreProjects: vi.fn(async () => []),
      setLastActiveProject: vi.fn(async () => {}),
      getLastActiveProject: vi.fn(async () => null),
    },
    desktopPrefs: overrides.desktop === null ? undefined : {
      getPrefs: vi.fn(async () => overrides.desktop ?? defaultDesktop),
      savePrefs: vi.fn(async () => true),
    },
    openExternal: vi.fn(async () => {}),
  };
}

describe("useSettingsStore", () => {
  beforeEach(() => {
    useSettingsStore.setState({ loaded: false, locale: "zh-CN", debugToolsEnabled: false, tabsEnabled: true, closeToTray: true, theme: "system" });
  });

  it("loads locale from general prefs", async () => {
    await useSettingsStore.getState().loadPrefs(createBridge({ general: { locale: "en" } }));
    expect(useSettingsStore.getState().locale).toBe("en");
  });

  it("defaults to zh-CN when no locale in prefs", async () => {
    await useSettingsStore.getState().loadPrefs(createBridge());
    expect(useSettingsStore.getState().locale).toBe("zh-CN");
  });

  it("changeLocale updates locale and persists via prefs channel", async () => {
    const bridge = createBridge({ general: { locale: "zh-CN" } });

    const ok = await useSettingsStore.getState().changeLocale(bridge, "en");

    expect(ok).toBe(true);
    expect(useSettingsStore.getState().locale).toBe("en");
    expect(bridge.prefs.savePrefs).toHaveBeenCalledWith({ locale: "en", tabsEnabled: true, theme: "system" });
  });

  it("loads desktop prefs when the channel exists and theme from general prefs", async () => {
    await useSettingsStore.getState().loadPrefs(createBridge({
      general: { locale: "zh-CN", theme: "dark" },
      desktop: { debugToolsEnabled: true, closeToTray: false },
    }));

    expect(useSettingsStore.getState().theme).toBe("dark");
    expect(useSettingsStore.getState().debugToolsEnabled).toBe(true);
    expect(useSettingsStore.getState().closeToTray).toBe(false);
    expect(useSettingsStore.getState().loaded).toBe(true);
  });

  it("loads tabsEnabled from general prefs", async () => {
    await useSettingsStore.getState().loadPrefs(createBridge({ general: { locale: "zh-CN", tabsEnabled: false } }));
    expect(useSettingsStore.getState().tabsEnabled).toBe(false);

    await useSettingsStore.getState().loadPrefs(createBridge({ general: { locale: "zh-CN" } }));
    expect(useSettingsStore.getState().tabsEnabled).toBe(true);
  });

  it("falls back to desktop defaults when the channel is absent while keeping general theme", async () => {
    await useSettingsStore.getState().loadPrefs(createBridge({ general: { locale: "zh-CN", theme: "dark" }, desktop: null }));

    expect(useSettingsStore.getState().theme).toBe("dark");
    expect(useSettingsStore.getState().tabsEnabled).toBe(true);
    expect(useSettingsStore.getState().debugToolsEnabled).toBe(false);
    expect(useSettingsStore.getState().closeToTray).toBe(true);
    expect(useSettingsStore.getState().loaded).toBe(true);
  });

  it("setTheme persists via the general prefs channel across all surfaces", async () => {
    const bridge = createBridge({ desktop: null });

    const ok = await useSettingsStore.getState().setTheme(bridge, "dark");

    expect(ok).toBe(true);
    expect(useSettingsStore.getState().theme).toBe("dark");
    expect(bridge.prefs.savePrefs).toHaveBeenCalledWith({
      locale: "zh-CN",
      tabsEnabled: true,
      theme: "dark",
    });
  });

  it("setDebugToolsEnabled preserves other desktop fields", async () => {
    const bridge = createBridge();

    await useSettingsStore.getState().setDebugToolsEnabled(bridge, true);

    expect(bridge.desktopPrefs?.savePrefs).toHaveBeenCalledWith({
      debugToolsEnabled: true,
      closeToTray: true,
    });
  });

  it("setTabsEnabled persists via the general prefs channel", async () => {
    const bridge = createBridge();
    useSettingsStore.setState({ locale: "en", tabsEnabled: true, theme: "light" });

    const ok = await useSettingsStore.getState().setTabsEnabled(bridge, false);

    expect(ok).toBe(true);
    expect(useSettingsStore.getState().tabsEnabled).toBe(false);
    expect(bridge.prefs.savePrefs).toHaveBeenCalledWith({ locale: "en", tabsEnabled: false, theme: "light" });
  });

  it("setCloseToTray preserves other desktop fields", async () => {
    const bridge = createBridge();

    await useSettingsStore.getState().setCloseToTray(bridge, false);

    expect(bridge.desktopPrefs?.savePrefs).toHaveBeenCalledWith({
      debugToolsEnabled: false,
      closeToTray: false,
    });
  });

  it("desktop setters are no-ops without the desktopPrefs channel", async () => {
    const bridge = createBridge({ desktop: null });

    const ok = await useSettingsStore.getState().setDebugToolsEnabled(bridge, true);

    expect(ok).toBe(false);
    expect(useSettingsStore.getState().debugToolsEnabled).toBe(true);
  });
});
