import type {
  HostBridge,
  ProjectSessionHostApi,
  ReleaseChannel,
} from "@spherse/app/host-bridge";
import {
  createEphemeralRpcClient,
  getSharedRpcClient,
} from "@spherse/app/lib/rpc/shared";
import {
  createLocalStorageLastActiveApi,
  createLocalStoragePrefsApi,
  isLoopbackHostname,
  openExternalUrl,
  restoreProjectsViaRpc,
  saveBlobToDisk,
} from "@spherse/app/shell-utils";
import { MobileConnectPage } from "./pages/MobileConnectPage";
import { validateConnectBaseUrl } from "./pages/connect/connect-validation";

declare const __SPHERSE_WEB_VERSION__: string;
declare const __SPHERSE_WEB_ENV__: string | undefined;

const RESTORE_TIMEOUT_MS = 10_000;

export function isDevDeployPath(pathname: string): boolean {
  return pathname.startsWith("/dev/web/") || pathname === "/dev/web";
}

export function resolveWebChannel(env: {
  pathname: string;
  hostname: string;
  mode: string;
  buildEnv?: string;
}): ReleaseChannel {
  if (env.mode === "development" || isLoopbackHostname(env.hostname)) {
    return "local";
  }
  const buildEnv =
    env.buildEnv ?? (typeof __SPHERSE_WEB_ENV__ !== "undefined" ? __SPHERSE_WEB_ENV__ : "");
  return buildEnv === "dev" || isDevDeployPath(env.pathname) ? "dev" : "prod";
}

export function resolveScopedStorageKey(key: string, pathname: string): string {
  return isDevDeployPath(pathname) ? `${key}:dev` : key;
}

const WEB_CHANNEL = resolveWebChannel({
  pathname: window.location.pathname,
  hostname: window.location.hostname,
  mode: import.meta.env.MODE,
});

const PREFS_STORAGE_KEY = resolveScopedStorageKey("spherse:prefs", window.location.pathname);
const LEGACY_SETTINGS_STORAGE_KEY = resolveScopedStorageKey("spherse:settings", window.location.pathname);
export const WEB_CONNECTION_STORAGE_KEY = resolveScopedStorageKey(
  "spherse:connection",
  window.location.pathname,
);
const LAST_ACTIVE_PROJECT_KEY = resolveScopedStorageKey(
  "spherse:last-active-project",
  window.location.pathname,
);

export interface WebConnection {
  baseUrl: string;
  token: string;
}

let memoryConnection: WebConnection | null = null;
let memoryFallbackActive = false;

function parseStoredConnection(raw: unknown): WebConnection | null {
  if (typeof raw !== "object" || raw === null) return null;
  const candidate = raw as { baseUrl?: unknown; token?: unknown };
  const urlResult = validateConnectBaseUrl(candidate.baseUrl);
  if (!urlResult.ok) return null;
  if (typeof candidate.token !== "string" || candidate.token.trim() === "") return null;
  return {
    baseUrl: urlResult.normalizedUrl,
    token: candidate.token.trim(),
  };
}

export function readWebConnection(): WebConnection | null {
  if (memoryFallbackActive) {
    return memoryConnection;
  }
  try {
    const raw = localStorage.getItem(WEB_CONNECTION_STORAGE_KEY);
    if (raw !== null) {
      return parseStoredConnection(JSON.parse(raw));
    }
  } catch {
    return memoryConnection;
  }
  return memoryConnection;
}

export function persistWebConnection(conn: WebConnection): boolean {
  const validated = parseStoredConnection(conn);
  if (!validated) return false;
  memoryConnection = validated;
  try {
    localStorage.setItem(WEB_CONNECTION_STORAGE_KEY, JSON.stringify(validated));
    memoryFallbackActive = false;
    return true;
  } catch {
    memoryFallbackActive = true;
    return false;
  }
}

export function clearWebConnection(): void {
  memoryConnection = null;
  memoryFallbackActive = false;
  try {
    localStorage.removeItem(WEB_CONNECTION_STORAGE_KEY);
  } catch {
    void 0;
  }
}

function createWebProjectApi(
  getBaseUrl: () => Promise<string>,
  getToken: () => Promise<string | null>,
  options?: { ephemeral?: boolean },
): ProjectSessionHostApi {
  return {
    async restoreProjects() {
      const baseUrl = await getBaseUrl();
      if (!baseUrl) return [];
      if (options?.ephemeral) {
        const token = await getToken();
        const client = createEphemeralRpcClient(baseUrl, token);
        try {
          return await restoreProjectsViaRpc(client, {
            fallbackOnInfoError: true,
            timeoutMs: RESTORE_TIMEOUT_MS,
          });
        } finally {
          client.dispose();
        }
      }
      const client = getSharedRpcClient(baseUrl, getToken);
      return restoreProjectsViaRpc(client, {
        fallbackOnInfoError: true,
        timeoutMs: RESTORE_TIMEOUT_MS,
      });
    },
    ...createLocalStorageLastActiveApi(LAST_ACTIVE_PROJECT_KEY),
  };
}

export function createCandidateWebHostBridge(
  baseBridge: HostBridge,
  conn: WebConnection,
): HostBridge {
  const normalizedBase = conn.baseUrl.replace(/\/+$/, "");
  const getBaseUrl = async () => normalizedBase;
  const getToken = async () => conn.token;
  return {
    ...baseBridge,
    getServerBaseUrl: getBaseUrl,
    getServerAccessToken: getToken,
    project: createWebProjectApi(getBaseUrl, getToken, { ephemeral: true }),
  };
}

export function createWebHostBridge(): HostBridge {
  const bridge: HostBridge = {
    surface: "web",
    channel: WEB_CHANNEL,
    startup: {
      redirectMissingProjectToIndex: true,
      restoreFailureNotice: "connect-failed",
    },
    getServerBaseUrl: async () => {
      const conn = readWebConnection();
      return conn?.baseUrl ?? "";
    },
    getServerAccessToken: async () => {
      const conn = readWebConnection();
      return conn?.token ?? null;
    },
    clearConnection: async () => {
      clearWebConnection();
    },
    getAppVersion: async () => __SPHERSE_WEB_VERSION__,
    prefs: createLocalStoragePrefsApi({
      storageKey: PREFS_STORAGE_KEY,
      defaultTabsEnabled: true,
      legacySettingsKey: LEGACY_SETTINGS_STORAGE_KEY,
    }),
    openExternal: openExternalUrl,
    saveBlob: saveBlobToDisk,
    project: createWebProjectApi(
      () => bridge.getServerBaseUrl(),
      () => bridge.getServerAccessToken?.() ?? Promise.resolve(null),
    ),
    renderConnectPage: () => <MobileConnectPage />,
  };
  return bridge;
}
