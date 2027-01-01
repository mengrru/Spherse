import { describe, expect, it, vi } from "vitest";

vi.mock("electron-store", () => ({
  default: class MockStore {
    private data: Record<string, unknown> = {};
    get(key: string) {
      return this.data[key];
    }
    set(key: string, value: unknown) {
      this.data[key] = value;
    }
    delete(key: string) {
      delete this.data[key];
    }
    clear() {
      this.data = {};
    }
  },
}));

vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => "/tmp/spherse-test-userdata" },
  nativeTheme: { themeSource: "system" },
}));

import { nativeTheme } from "electron";
import {
  settingsStore,
  getHostPrefs,
  getGeneralPrefs,
  saveGeneralPrefs,
  getDesktopPrefs,
  saveDesktopPrefs,
  getCloseToTray,
  getLocale,
  getMobileAccess,
  setMobileAccess,
  getServerToken,
  setServerToken,
  generateAccessToken,
  getModelSettingsPath,
  getOpenProjects,
  addOpenProject,
  updateOpenProjectName,
} from "./settings.js";

describe("hostPrefs", () => {
  it("returns defaults on fresh install", () => {
    settingsStore.set("hostPrefs", undefined);
    expect(getHostPrefs()).toEqual({
      locale: "zh-CN",
      theme: "system",
      tabsEnabled: true,
      debugToolsEnabled: false,
      closeToTray: true,
    });
    expect(getGeneralPrefs()).toEqual({ locale: "zh-CN", tabsEnabled: true, theme: "system" });
    expect(getDesktopPrefs()).toEqual({
      debugToolsEnabled: false,
      closeToTray: true,
    });
  });

  it("merges stored hostPrefs over defaults", () => {
    settingsStore.set("hostPrefs", { locale: "en", theme: "dark", tabsEnabled: false, debugToolsEnabled: true, closeToTray: false });
    expect(getHostPrefs()).toEqual({
      locale: "en",
      theme: "dark",
      tabsEnabled: false,
      debugToolsEnabled: true,
      closeToTray: false,
    });
    expect(getGeneralPrefs()).toEqual({ locale: "en", tabsEnabled: false, theme: "dark" });
    expect(getDesktopPrefs()).toEqual({
      debugToolsEnabled: true,
      closeToTray: false,
    });
    expect(getCloseToTray()).toBe(false);
    expect(getLocale()).toBe("en");
  });

  it("saveGeneralPrefs updates locale/tabsEnabled and preserves theme when omitted", () => {
    settingsStore.set("hostPrefs", { locale: "zh-CN", theme: "dark", tabsEnabled: true, debugToolsEnabled: true, closeToTray: false });
    saveGeneralPrefs({ locale: "en", tabsEnabled: false });
    expect(settingsStore.get("hostPrefs")).toEqual({
      locale: "en",
      theme: "dark",
      tabsEnabled: false,
      debugToolsEnabled: true,
      closeToTray: false,
    });
  });

  it("saveGeneralPrefs persists theme and applies theme source when provided", () => {
    settingsStore.set("hostPrefs", { locale: "zh-CN", theme: "system", tabsEnabled: true, debugToolsEnabled: false, closeToTray: true });
    saveGeneralPrefs({ locale: "zh-CN", tabsEnabled: true, theme: "dark" });
    expect(settingsStore.get("hostPrefs")).toMatchObject({ theme: "dark" });
    expect(nativeTheme.themeSource).toBe("dark");
  });

  it("saveDesktopPrefs persists desktop-only fields without clobbering theme", () => {
    settingsStore.set("hostPrefs", { locale: "zh-CN", theme: "light", tabsEnabled: true, debugToolsEnabled: false, closeToTray: true });
    saveDesktopPrefs({ debugToolsEnabled: true, closeToTray: false });
    expect(settingsStore.get("hostPrefs")).toMatchObject({
      theme: "light",
      debugToolsEnabled: true,
      closeToTray: false,
    });
  });

  it("defaults closeToTray to false in an unpackaged dev run", () => {
    vi.stubEnv("NODE_ENV", "development");
    try {
      settingsStore.set("hostPrefs", undefined);
      expect(getCloseToTray()).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("mobileAccess top-level key", () => {
  it("defaults mode to quick and other fields to empty", () => {
    settingsStore.set("mobileAccess", undefined);
    expect(getMobileAccess()).toEqual({ enabled: false, token: undefined, mode: "quick", publicDomain: undefined });
  });

  it("setMobileAccess merges patch preserving untouched fields", () => {
    settingsStore.set("mobileAccess", undefined);
    setMobileAccess({ enabled: true, token: "abc", mode: "manual", publicDomain: "https://a.com" });
    setMobileAccess({ publicDomain: "https://b.com" });
    expect(getMobileAccess()).toEqual({
      enabled: true,
      token: "abc",
      mode: "manual",
      publicDomain: "https://b.com",
    });
  });
});

describe("serverToken", () => {
  it("generates and persists when nothing exists", () => {
    settingsStore.set("serverToken", undefined);
    settingsStore.set("mobileAccess", undefined);
    const token = getServerToken();
    expect(token).toBeTruthy();
    expect(settingsStore.get("serverToken")).toBe(token);
  });

  it("falls back to top-level mobileAccess.token", () => {
    settingsStore.set("serverToken", undefined);
    settingsStore.set("mobileAccess", { enabled: true, token: "legacy-tok" });
    expect(getServerToken()).toBe("legacy-tok");
    expect(settingsStore.get("serverToken")).toBe("legacy-tok");
  });

  it("prefers existing serverToken over mobileAccess token", () => {
    settingsStore.set("mobileAccess", { enabled: true, token: "legacy-tok" });
    settingsStore.set("serverToken", "current-tok");
    expect(getServerToken()).toBe("current-tok");
  });

  it("setServerToken overwrites and getServerToken returns it", () => {
    settingsStore.set("serverToken", "a");
    setServerToken("b");
    expect(getServerToken()).toBe("b");
  });

  it("generateAccessToken produces distinct secrets", () => {
    expect(generateAccessToken()).not.toBe(generateAccessToken());
  });
});

describe("getModelSettingsPath", () => {
  it("lives under userData", () => {
    expect(getModelSettingsPath()).toBe("/tmp/spherse-test-userdata/model-settings.json");
  });
});

describe("openProjects name persistence", () => {
  it("stores provided name on addOpenProject and updates by id or path via updateOpenProjectName", () => {
    settingsStore.set("openProjects", undefined);
    addOpenProject("p1", "/spaces/folder-1", "My Space");
    expect(getOpenProjects()).toEqual([
      expect.objectContaining({ id: "p1", path: "/spaces/folder-1", name: "My Space" }),
    ]);

    updateOpenProjectName("p1", "  Updated Space  ");
    expect(getOpenProjects()[0]?.name).toBe("Updated Space");

    updateOpenProjectName("p1-new", "Synced By Path", "/spaces/folder-1");
    expect(getOpenProjects()[0]).toMatchObject({
      id: "p1-new",
      path: "/spaces/folder-1",
      name: "Synced By Path",
    });
  });
});
