import type {
  HostBridge,
  HostPrefsApi,
  ProjectExportMode,
  ProjectHostApi,
  RestoredProject,
} from "@spherse/app/host-bridge";
import { getSharedRpcClient } from "@spherse/app/lib/rpc/shared";
import { createTypedRpcClient } from "@spherse/rpc";
import { createBrowserAuthApi } from "./auth/cloud-auth.js";
import { gracefulStopDefaultRuntimeWorker } from "./client/runtime-transport.js";
import { createBrowserPreviewSandbox } from "./sandbox/host-sandbox.js";
import { resolveBrowserChannel } from "./channel.js";
import { storageKeyScope } from "./storage-scope.js";

declare const __SPHERSE_BROWSER_VERSION__: string;

const PREFS_STORAGE_KEY = `spherse:prefs${storageKeyScope()}`;
const LAST_ACTIVE_PROJECT_KEY = `spherse:last-active-project${storageKeyScope()}`;
const PLACEHOLDER_LAST_OPENED = new Date(0).toISOString();

export interface BrowserHostBridgeOptions {
  readonly onResumeRuntime?: () => void;
}

export function createBrowserHostBridge(options: BrowserHostBridgeOptions = {}): HostBridge {
  const rpcClient = getSharedRpcClient(window.location.origin, () => null);
  const typed = createTypedRpcClient(rpcClient);
  const channel = resolveBrowserChannel();
  const auth = createBrowserAuthApi({
    onSyncAuthToRuntime: async (authenticated) => {
      await typed.call("settings.syncCloudAuth", { authenticated });
    },
    onRuntimeReopen: (listener) => rpcClient.onReopen(listener),
    onBeforeOAuthNavigate: () => gracefulStopDefaultRuntimeWorker(),
    onCancelOAuthNavigate: options.onResumeRuntime,
  });
  const previewSandbox = createBrowserPreviewSandbox();

  const saveBlob = async (filename: string, blob: Blob): Promise<void> => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const projectApi: ProjectHostApi = {
    openMode: "create-name",
    async selectDirectory() {
      return null;
    },
    async selectSkillZip() {
      return null;
    },
    async openProject(name: string) {
      const result = await typed.call("browser.createProject", { name });
      return { projectId: result.projectId };
    },
    async createQuickStartProject(options: { name: string; locale: string }) {
      const result = await typed.call("browser.createProject", {
        name: options.name,
        template: "quickstart",
        locale: options.locale,
      });
      return { projectId: result.projectId };
    },
    async importProjectZip(file: File) {
      const result = await typed.call("browser.importProject", { file, filename: file.name });
      return { projectId: result.projectId };
    },
    async exportProjectZip(projectId: string, mode?: ProjectExportMode) {
      const { exportBrowserProjectZip } = await import("./project-export.js");
      const { filename, blob } = await exportBrowserProjectZip(
        projectId,
        (id) => typed.call("connection.projectInfo", { projectId: id }),
        mode ? { mode } : undefined,
      );
      await saveBlob(filename, blob);
      return { filename };
    },
    async restoreProjects() {
      const entries = await typed.call("connection.projects");
      if (entries.length === 0) return [];
      const infos = await Promise.allSettled(
        entries.map((entry) => typed.call("connection.projectInfo", { projectId: entry.id })),
      );
      const restored: RestoredProject[] = [];
      infos.forEach((result, index) => {
        if (result.status === "fulfilled") {
          restored.push({
            id: result.value.id,
            path: result.value.rootPath,
            name: result.value.name,
            lastOpened: entries[index].lastOpened ?? result.value.lastOpened ?? PLACEHOLDER_LAST_OPENED,
          });
        }
      });
      return restored;
    },
    async addOpenProject() {},
    async closeProject() {},
    async openProjectFolder() {},
    async openFileExternal() {},
    async setLastActiveProject(id: string | null) {
      if (id === null) localStorage.removeItem(LAST_ACTIVE_PROJECT_KEY);
      else localStorage.setItem(LAST_ACTIVE_PROJECT_KEY, id);
    },
    async getLastActiveProject() {
      return localStorage.getItem(LAST_ACTIVE_PROJECT_KEY);
    },
  };

  const prefsApi: HostPrefsApi = {
    async getPrefs() {
      try {
        const raw = localStorage.getItem(PREFS_STORAGE_KEY);
        const stored = raw ? (JSON.parse(raw) as { locale?: string; tabsEnabled?: boolean }) : null;
        return { locale: stored?.locale ?? "zh-CN", tabsEnabled: stored?.tabsEnabled ?? false };
      } catch {
        return { locale: "zh-CN", tabsEnabled: false };
      }
    },
    async savePrefs(prefs) {
      try {
        const raw = localStorage.getItem(PREFS_STORAGE_KEY);
        const current = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify({ ...current, ...prefs }));
        return true;
      } catch {
        return false;
      }
    },
  };

  return {
    surface: "browser",
    channel,
    startup: {
      redirectMissingProjectToIndex: true,
      restoreFailureNotice: "runtime-recovery",
    },
    getServerBaseUrl: async () => window.location.origin,
    getServerAccessToken: async () => null,
    getAppVersion: async () => __SPHERSE_BROWSER_VERSION__,
    prefs: prefsApi,
    openExternal: async (url: string) => {
      try {
        const parsed = new URL(url);
        if (!["http:", "https:", "mailto:", "tel:"].includes(parsed.protocol)) return;
      } catch {
        return;
      }
      window.open(url, "_blank", "noopener,noreferrer");
    },
    saveBlob,
    project: projectApi,
    previewSandbox,
    ...(auth ? { auth } : {}),
  };
}
