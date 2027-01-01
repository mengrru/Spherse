import { vi } from "vitest";
import type { BrowserProjectHostApi, HostBridge } from "../lib/host-bridge";

export type HostBridgeOverrides = Partial<HostBridge>;

export function createMockBrowserProjectApi(
  overrides: Partial<BrowserProjectHostApi> = {},
): BrowserProjectHostApi {
  return {
    createProject: vi.fn(async (name: string) => ({ projectId: `p-${name}` })),
    createQuickStartProject: vi.fn(async () => ({ projectId: "p-quickstart" })),
    importProjectZip: vi.fn(async () => ({ projectId: "p-imported" })),
    exportProjectZip: vi.fn(async () => ({ filename: "backup.zip" })),
    deleteProject: vi.fn(async () => ({})),
    ...overrides,
  };
}

export function createMockHostBridge(overrides: HostBridgeOverrides = {}): HostBridge {
  const base: HostBridge = {
    surface: "desktop",
    getServerBaseUrl: vi.fn(async () => "http://localhost:5173"),
    getAppVersion: vi.fn(async () => "0.0.0-test"),
    prefs: {
      getPrefs: vi.fn(async () => ({ locale: "zh-CN", tabsEnabled: true, theme: "system" as const })),
      savePrefs: vi.fn(async () => true),
    },
    project: {
      restoreProjects: vi.fn(async () => []),
      setLastActiveProject: vi.fn(async () => {}),
      getLastActiveProject: vi.fn(async () => null),
    },
    openExternal: vi.fn(async () => {}),
  };
  return { ...base, ...overrides };
}
