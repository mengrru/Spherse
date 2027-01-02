import type {
  BrowserProjectHostApi,
  HostBridge,
  ProjectExportMode,
  ProjectSessionHostApi,
} from "@spherse/app/host-bridge";
import { getSharedRpcClient } from "@spherse/app/lib/rpc/shared";
import {
  createLocalStorageLastActiveApi,
  createLocalStoragePrefsApi,
  openExternalUrl,
  restoreProjectsViaRpc,
  saveBlobToDisk,
} from "@spherse/app/shell-utils";
import { createTypedRpcClient } from "@spherse/rpc";
import { createBrowserAuthApi } from "./auth/cloud-auth.js";
import {
  exportProjectZipFromDefaultRuntimeWorker,
  gracefulStopDefaultRuntimeWorker,
  readPreviewFromDefaultRuntimeWorker,
} from "./client/runtime-transport.js";
import { createBrowserPreviewSandbox } from "./sandbox/host-sandbox.js";
import { resolveBrowserChannel } from "./channel.js";
import { storageKeyScope } from "./storage-scope.js";

declare const __SPHERSE_BROWSER_VERSION__: string;

const PREFS_STORAGE_KEY = `spherse:prefs${storageKeyScope()}`;
const LAST_ACTIVE_PROJECT_KEY = `spherse:last-active-project${storageKeyScope()}`;

export interface CreateBrowserHostBridgeOptions {
  readonly onForegroundResume?: (listener: () => void) => () => void;
  readonly onBeforeOAuthNavigate?: () => Promise<void>;
}

export function createBrowserHostBridge(options: CreateBrowserHostBridgeOptions = {}): HostBridge {
  const rpcClient = getSharedRpcClient(window.location.origin, () => null);
  const typed = createTypedRpcClient(rpcClient);
  const channel = resolveBrowserChannel();
  const rawAuth = createBrowserAuthApi({
    onSyncAuthToRuntime: async (authenticated) => {
      await typed.call("settings.syncCloudAuth", { authenticated });
    },
    onRuntimeReopen: (listener) => rpcClient.onReopen(listener),
    onForegroundResume: options.onForegroundResume,
    onBeforeOAuthNavigate: options.onBeforeOAuthNavigate ?? (() => gracefulStopDefaultRuntimeWorker()),
  });
  const unsubSyncResume =
    rawAuth && options.onForegroundResume
      ? options.onForegroundResume(() => {
          void typed.call("sync.onForegroundResume").catch(() => undefined);
        })
      : undefined;
  const auth = rawAuth
    ? {
        ...rawAuth,
        dispose: () => {
          unsubSyncResume?.();
          rawAuth.dispose?.();
        },
      }
    : undefined;
  const previewSandbox = createBrowserPreviewSandbox({
    readPreview: readPreviewFromDefaultRuntimeWorker,
  });

  const project: ProjectSessionHostApi = {
    restoreProjects: () => restoreProjectsViaRpc(rpcClient),
    ...createLocalStorageLastActiveApi(LAST_ACTIVE_PROJECT_KEY),
  };

  const browserProject: BrowserProjectHostApi = {
    async createProject(name: string) {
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
      const { filename, blob } = await exportProjectZipFromDefaultRuntimeWorker(projectId, mode);
      await saveBlobToDisk(filename, blob);
      return { filename };
    },
    async deleteProject(projectId: string) {
      const result = await typed.call("browser.deleteProject", { projectId });
      return result.cleanupDeferred ? { cleanupDeferred: true } : {};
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
    prefs: createLocalStoragePrefsApi({
      storageKey: PREFS_STORAGE_KEY,
      defaultTabsEnabled: false,
    }),
    openExternal: openExternalUrl,
    saveBlob: saveBlobToDisk,
    project,
    browserProject,
    previewSandbox,
    ...(auth ? { auth } : {}),
  };
}
