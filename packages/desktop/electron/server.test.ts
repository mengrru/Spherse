import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mobileStore: { enabled: boolean; mode?: "quick" | "manual"; publicDomain?: string; token?: string } = {
  enabled: false,
};

let tunnelState = {
  status: "stopped" as "stopped" | "starting" | "running" | "error",
  publicUrl: null as string | null,
  startedAt: null as string | null,
  error: null as string | null,
};

const addedHosts: string[] = [];
const removedHosts: string[] = [];
let currentHosts = new Set<string>();

const { appMock, updateOpenProjectNameMock } = vi.hoisted(() => ({
  appMock: { getVersion: () => "0.0.0-test", isPackaged: false },
  updateOpenProjectNameMock: vi.fn(),
}));

vi.mock("electron", () => ({
  app: appMock,
}));

vi.mock("@spherse/server", () => ({
  createMultiProjectServer: vi.fn(async () => {
    addedHosts.length = 0;
    removedHosts.length = 0;
    currentHosts = new Set<string>();
    return {
      fastify: { server: { address: () => ({ port: 1 }) }, close: async () => undefined },
      registry: { register: async () => ({}), listInfo: () => [], removeAll: async () => undefined },
      logger: { info: () => undefined, warn: () => undefined },
      close: async () => undefined,
      addAllowedHosts: (hosts: string[]) => {
        addedHosts.push(...hosts);
        for (const host of hosts) currentHosts.add(host);
      },
      removeAllowedHosts: (hosts: string[]) => {
        removedHosts.push(...hosts);
        for (const host of hosts) currentHosts.delete(host);
      },
    };
  }),
}));

vi.mock("./settings.js", () => ({
  getServerToken: () => "server-token",
  getMobileAccess: () => ({ ...mobileStore, mode: mobileStore.mode ?? "quick" }),
  getModelSettingsPath: () => "/tmp/spherse-test-userdata/model-settings.json",
  getLocale: () => "zh-CN",
  updateOpenProjectName: (...args: unknown[]) => updateOpenProjectNameMock(...args),
}));

vi.mock("./tunnel/manager.js", () => ({
  getTunnelManager: () => ({ getState: () => ({ ...tunnelState }) }),
}));

import { createMultiProjectServer } from "@spherse/server";
import { ensureServer, restartServer, syncAllowedHosts, getServerPort } from "./server.js";

function currentDynamicHosts(): string[] {
  return [...currentHosts];
}

describe("rpc debug gateway switch", () => {
  afterEach(async () => {
    await restartServer();
    appMock.isPackaged = false;
    vi.mocked(createMultiProjectServer).mockClear();
  });

  it("enables the gateway only for the unpackaged (dev) app", async () => {
    appMock.isPackaged = false;
    await ensureServer();
    expect(vi.mocked(createMultiProjectServer).mock.calls.at(-1)?.[0]).toMatchObject({ rpcDebug: true });
  });

  it("disables the gateway for the packaged app", async () => {
    appMock.isPackaged = true;
    await ensureServer();
    expect(vi.mocked(createMultiProjectServer).mock.calls.at(-1)?.[0]).toMatchObject({ rpcDebug: false });
  });

  it("wires onProjectUpdated to updateOpenProjectName", async () => {
    updateOpenProjectNameMock.mockClear();
    await ensureServer();
    const opts = vi.mocked(createMultiProjectServer).mock.calls.at(-1)?.[0];
    await opts?.onProjectUpdated?.({ id: "p1", name: "Renamed", rootPath: "/safe/p1" });
    expect(updateOpenProjectNameMock).toHaveBeenCalledWith("p1", "Renamed", "/safe/p1");
  });
});

describe("syncAllowedHosts", () => {
  beforeEach(async () => {
    mobileStore.enabled = false;
    mobileStore.mode = "quick";
    mobileStore.publicDomain = undefined;
    mobileStore.token = undefined;
    tunnelState = { status: "stopped", publicUrl: null, startedAt: null, error: null };
    await restartServer();
    await ensureServer();
    addedHosts.length = 0;
    removedHosts.length = 0;
  });

  it("registers nothing when mobile access is disabled", () => {
    tunnelState = { status: "running", publicUrl: "https://abc.trycloudflare.com", startedAt: null, error: null };
    mobileStore.enabled = false;
    mobileStore.mode = "quick";
    syncAllowedHosts();
    expect(addedHosts).toEqual([]);
    expect(removedHosts).toEqual([]);
  });

  it("registers tunnel publicUrl in quick mode when enabled", () => {
    tunnelState = { status: "running", publicUrl: "https://abc.trycloudflare.com", startedAt: null, error: null };
    mobileStore.enabled = true;
    mobileStore.mode = "quick";
    syncAllowedHosts();
    expect(addedHosts).toEqual(["https://abc.trycloudflare.com"]);
  });

  it("registers publicDomain in manual mode regardless of enabled", () => {
    mobileStore.mode = "manual";
    mobileStore.publicDomain = "https://spherse.example.com";
    mobileStore.enabled = false;
    syncAllowedHosts();
    expect(addedHosts).toEqual(["https://spherse.example.com"]);

    mobileStore.enabled = true;
    addedHosts.length = 0;
    syncAllowedHosts();
    expect(addedHosts).toEqual(["https://spherse.example.com"]);
  });

  it("removes manual domain after switching to disabled quick mode", () => {
    mobileStore.mode = "manual";
    mobileStore.publicDomain = "https://spherse.example.com";
    syncAllowedHosts();
    expect(currentDynamicHosts()).toEqual(["https://spherse.example.com"]);

    mobileStore.mode = "quick";
    mobileStore.enabled = false;
    syncAllowedHosts();
    expect(currentDynamicHosts()).toEqual([]);
  });

  it("replaces manual domain when publicDomain changes", () => {
    mobileStore.mode = "manual";
    mobileStore.publicDomain = "https://old.example.com";
    syncAllowedHosts();
    mobileStore.publicDomain = "https://new.example.com";
    syncAllowedHosts();
    expect(removedHosts).toEqual(["https://old.example.com"]);
    expect(currentDynamicHosts()).toEqual(["https://new.example.com"]);
  });

  it("replaces previous hosts when tunnel url changes", () => {
    tunnelState = { status: "running", publicUrl: "https://old.trycloudflare.com", startedAt: null, error: null };
    mobileStore.enabled = true;
    mobileStore.mode = "quick";
    syncAllowedHosts();
    tunnelState = { status: "running", publicUrl: "https://new.trycloudflare.com", startedAt: null, error: null };
    syncAllowedHosts();
    expect(removedHosts).toEqual(["https://old.trycloudflare.com"]);
    expect(currentDynamicHosts()).toEqual(["https://new.trycloudflare.com"]);
  });

  it("removes hosts when disabled", () => {
    tunnelState = { status: "running", publicUrl: "https://abc.trycloudflare.com", startedAt: null, error: null };
    mobileStore.enabled = true;
    mobileStore.mode = "quick";
    syncAllowedHosts();
    mobileStore.enabled = false;
    syncAllowedHosts();
    expect(currentDynamicHosts()).toEqual([]);
  });

  it("replays desired hosts on a fresh server instance after restart (manual regenerate path)", async () => {
    mobileStore.mode = "manual";
    mobileStore.publicDomain = "https://spherse.example.com";
    await restartServer();
    await ensureServer();
    expect(currentDynamicHosts()).toEqual(["https://spherse.example.com"]);

    await restartServer();
    await ensureServer();
    expect(currentDynamicHosts()).toEqual(["https://spherse.example.com"]);
    expect(getServerPort()).toBe(1);
  });
});
