import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RpcClient } from "@spherse/rpc";
import {
  createLocalStorageLastActiveApi,
  createLocalStoragePrefsApi,
  isLoopbackHostname,
  openExternalUrl,
  restoreProjectsViaRpc,
  saveBlobToDisk,
} from "./shell-utils";

describe("shell-utils", () => {
  const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
  const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (originalCreateObjectURL) {
      Object.defineProperty(URL, "createObjectURL", originalCreateObjectURL);
    } else {
      delete (URL as unknown as Record<string, unknown>).createObjectURL;
    }
    if (originalRevokeObjectURL) {
      Object.defineProperty(URL, "revokeObjectURL", originalRevokeObjectURL);
    } else {
      delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
    }
    localStorage.clear();
  });

  it("identifies loopback hostnames case-insensitively", () => {
    expect(isLoopbackHostname("localhost")).toBe(true);
    expect(isLoopbackHostname("LOCALHOST")).toBe(true);
    expect(isLoopbackHostname("127.0.0.1")).toBe(true);
    expect(isLoopbackHostname("::1")).toBe(true);
    expect(isLoopbackHostname("[::1]")).toBe(true);
    expect(isLoopbackHostname("spherse.app")).toBe(false);
  });

  it("enforces protocol allowlist in openExternalUrl", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    await openExternalUrl("https://spherse.app");
    await openExternalUrl("http://localhost:3000");
    await openExternalUrl("mailto:hi@spherse.app");
    await openExternalUrl("tel:+123456");
    await openExternalUrl("javascript:alert(1)");
    await openExternalUrl("data:text/html,x");
    await openExternalUrl("not a url");

    expect(openSpy).toHaveBeenCalledTimes(4);
    expect(openSpy).toHaveBeenNthCalledWith(1, "https://spherse.app", "_blank", "noopener,noreferrer");
  });

  it("downloads blobs and revokes object URL after 60s", async () => {
    vi.useFakeTimers();
    const createObjectURL = vi.fn(() => "blob:test-url");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    await saveBlobToDisk("export.zip", new Blob(["abc"]));

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(59_999);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:test-url");
  });

  it("reads, migrates, preserves extra fields, and self-heals corrupted JSON in createLocalStoragePrefsApi", async () => {
    localStorage.setItem("legacy:settings", JSON.stringify({ locale: "en" }));
    const api = createLocalStoragePrefsApi({
      storageKey: "test:prefs",
      defaultTabsEnabled: false,
      legacySettingsKey: "legacy:settings",
    });

    expect(await api.getPrefs()).toEqual({ locale: "en", tabsEnabled: false, theme: "system" });
    expect(localStorage.getItem("legacy:settings")).toBeNull();

    localStorage.setItem("test:prefs", JSON.stringify({ locale: "en", theme: "dark", extraKey: 42 }));
    expect(await api.savePrefs({ locale: "zh-TW", tabsEnabled: true })).toBe(true);
    expect(JSON.parse(localStorage.getItem("test:prefs") ?? "{}")).toEqual({
      locale: "zh-TW",
      tabsEnabled: true,
      theme: "dark",
      extraKey: 42,
    });
    expect(await api.getPrefs()).toEqual({ locale: "zh-TW", tabsEnabled: true, theme: "dark" });

    expect(await api.savePrefs({ locale: "zh-TW", tabsEnabled: true, theme: "light" })).toBe(true);
    expect(await api.getPrefs()).toEqual({ locale: "zh-TW", tabsEnabled: true, theme: "light" });

    localStorage.setItem("test:prefs", JSON.stringify({ locale: "en", theme: "unknown" }));
    expect(await api.getPrefs()).toEqual({ locale: "en", tabsEnabled: false, theme: "system" });

    localStorage.setItem("test:prefs", "{corrupted-json");
    expect(await api.savePrefs({ locale: "zh-CN", tabsEnabled: false, theme: "dark" })).toBe(true);
    expect(JSON.parse(localStorage.getItem("test:prefs") ?? "{}")).toEqual({
      locale: "zh-CN",
      tabsEnabled: false,
      theme: "dark",
    });

    localStorage.setItem("test:prefs", "[1,2,3]");
    expect(await api.savePrefs({ locale: "en", tabsEnabled: true })).toBe(true);
    expect(JSON.parse(localStorage.getItem("test:prefs") ?? "{}")).toEqual({
      locale: "en",
      tabsEnabled: true,
    });

    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceeded");
    });
    expect(await api.savePrefs({ locale: "en", tabsEnabled: true })).toBe(false);
  });

  it("safely gets, sets, and clears lastActiveProject even when localStorage throws", async () => {
    const api = createLocalStorageLastActiveApi("test:last-active");
    await api.setLastActiveProject("p1");
    expect(await api.getLastActiveProject()).toBe("p1");
    await api.clearLastActiveProject?.();
    expect(await api.getLastActiveProject()).toBeNull();

    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(localStorage, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(localStorage, "removeItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    await expect(api.setLastActiveProject("p2")).resolves.toBeUndefined();
    expect(await api.getLastActiveProject()).toBeNull();
    await expect(api.clearLastActiveProject?.()).resolves.toBeUndefined();
  });

  it("restores projects via RPC with lastOpened precedence, optional fallback, and timeout", async () => {
    const call = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === "connection.projects") {
        return [
          { id: "p1", name: "One", lastOpened: "2026-01-01T00:00:00.000Z" },
          { id: "p2", name: "Two", lastOpened: "2026-01-03T00:00:00.000Z" },
          { id: "p3", name: "Three" },
        ];
      }
      if (method === "connection.projectInfo" && params?.projectId === "p1") {
        return {
          id: "p1",
          name: "One Info",
          rootPath: "/p1",
          lastOpened: "2026-01-02T00:00:00.000Z",
        };
      }
      if (method === "connection.projectInfo" && params?.projectId === "p2") {
        return {
          id: "p2",
          name: "Two Info",
          rootPath: "/p2",
        };
      }
      throw new Error("info failed");
    });
    const fakeClient = { call } as unknown as RpcClient;

    expect(await restoreProjectsViaRpc(fakeClient)).toEqual([
      { id: "p1", path: "/p1", name: "One Info", lastOpened: "2026-01-02T00:00:00.000Z" },
      { id: "p2", path: "/p2", name: "Two Info", lastOpened: "2026-01-03T00:00:00.000Z" },
    ]);

    expect(await restoreProjectsViaRpc(fakeClient, { fallbackOnInfoError: true })).toEqual([
      { id: "p1", path: "/p1", name: "One Info", lastOpened: "2026-01-02T00:00:00.000Z" },
      { id: "p2", path: "/p2", name: "Two Info", lastOpened: "2026-01-03T00:00:00.000Z" },
      { id: "p3", path: "", name: "Three", lastOpened: new Date(0).toISOString() },
    ]);

    vi.useFakeTimers();
    const hangingClient = { call: vi.fn(() => new Promise(() => {})) } as unknown as RpcClient;
    const pending = restoreProjectsViaRpc(hangingClient, { timeoutMs: 2_000 });
    const expectation = expect(pending).rejects.toThrow("connection.projects: request timed out (2s)");
    await vi.advanceTimersByTimeAsync(2_000);
    await expectation;
  });
});
