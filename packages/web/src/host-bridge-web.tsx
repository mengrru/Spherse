import type {
  HostBridge,
  HostPrefsApi,
  ProjectHostApi,
  ReleaseChannel,
  RestoredProject,
} from "@spherse/app/host-bridge";
import { MobileConnectPage } from "./pages/MobileConnectPage";
import { validateConnectBaseUrl } from "./pages/connect/connect-validation";

declare const __SPHERSE_WEB_VERSION__: string;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function isDevDeployPath(pathname: string): boolean {
  return pathname.startsWith("/dev/web/") || pathname === "/dev/web";
}

export function resolveWebChannel(env: {
  pathname: string;
  hostname: string;
  mode: string;
}): ReleaseChannel {
  if (env.mode === "development" || LOOPBACK_HOSTS.has(env.hostname.toLowerCase())) {
    return "local";
  }
  return isDevDeployPath(env.pathname) ? "dev" : "prod";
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

const PLACEHOLDER_LAST_OPENED = new Date(0).toISOString();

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

function readStoredPrefs(): { locale?: string; tabsEnabled?: boolean } | null {
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (raw) return JSON.parse(raw) as { locale?: string; tabsEnabled?: boolean };
    const legacyRaw = localStorage.getItem(LEGACY_SETTINGS_STORAGE_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw) as { locale?: string };
      if (legacy.locale) {
        localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify({ locale: legacy.locale }));
      }
      localStorage.removeItem(LEGACY_SETTINGS_STORAGE_KEY);
      return { locale: legacy.locale };
    }
    return null;
  } catch {
    return null;
  }
}

function createWebPrefsApi(): HostPrefsApi {
  return {
    async getPrefs() {
      const stored = readStoredPrefs();
      return { locale: stored?.locale ?? "zh-CN", tabsEnabled: stored?.tabsEnabled ?? true };
    },
    async savePrefs(prefs) {
      try {
        localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
        return true;
      } catch {
        return false;
      }
    },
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
): ProjectHostApi {
  async function fetchJson<T>(path: string): Promise<T> {
    const baseUrl = await getBaseUrl();
    const token = await getToken();
    const url = new URL(`${baseUrl}${path}`);
    if (token) url.searchParams.set("token", token);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        const bodyHint = body.slice(0, 120).replace(/\s+/g, " ");
        throw new Error(`${path}: ${res.status} ${res.statusText}${bodyHint ? ` — ${bodyHint}` : ""}`);
      }
      return (await res.json()) as T;
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        throw new Error(`${path}: request timed out (10s)`);
      }
      throw err;
    } finally {
      clearTimeout(timeout);
    }
  }

  return {
    async selectDirectory() {
      return null;
    },
    async selectSkillZip() {
      return null;
    },
    async openProject() {
      throw new Error("openProject is not supported on web");
    },
    async restoreProjects() {
      const entries = await fetchJson<Array<{ id: string; name: string; lastOpened?: string }>>("/api/projects");
      if (entries.length === 0) return [];
      const infos = await Promise.allSettled(
        entries.map((entry) =>
          fetchJson<{ id: string; name: string; rootPath: string; lastOpened?: string }>(
            `/api/projects/${encodeURIComponent(entry.id)}/info`,
          ),
        ),
      );
      const restored: RestoredProject[] = [];
      infos.forEach((result, index) => {
        if (result.status === "fulfilled") {
          const info = result.value;
          restored.push({
            id: info.id,
            path: info.rootPath,
            name: info.name,
            lastOpened: info.lastOpened ?? PLACEHOLDER_LAST_OPENED,
          });
        } else {
          const entry = entries[index];
          restored.push({
            id: entry.id,
            path: "",
            name: entry.name,
            lastOpened: entry.lastOpened ?? PLACEHOLDER_LAST_OPENED,
          });
        }
      });
      return restored;
    },
    async addOpenProject() {
      void 0;
    },
    async closeProject() {
      void 0;
    },
    async openProjectFolder() {
      void 0;
    },
    async openFileExternal() {
      void 0;
    },
    async setLastActiveProject(projectId) {
      try {
        localStorage.setItem(LAST_ACTIVE_PROJECT_KEY, projectId);
      } catch {
        void 0;
      }
    },
    async getLastActiveProject() {
      try {
        return localStorage.getItem(LAST_ACTIVE_PROJECT_KEY);
      } catch {
        return null;
      }
    },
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
    project: createWebProjectApi(getBaseUrl, getToken),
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
    prefs: createWebPrefsApi(),
    openExternal: async (url: string) => {
      try {
        const parsed = new URL(url);
        if (!["http:", "https:", "mailto:", "tel:"].includes(parsed.protocol)) return;
      } catch {
        return;
      }
      window.open(url, "_blank", "noopener,noreferrer");
    },
    saveBlob: async (filename: string, blob: Blob) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    project: createWebProjectApi(
      () => bridge.getServerBaseUrl(),
      () => bridge.getServerAccessToken?.() ?? Promise.resolve(null),
    ),
    renderConnectPage: () => <MobileConnectPage />,
  };
  return bridge;
}
