import { createTypedRpcClient, type RpcClient } from "@spherse/rpc";
import { normalizeThemeMode } from "./document-theme";
import type { HostPrefsApi, ProjectSessionHostApi, RestoredProject } from "./host-bridge";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const ALLOWED_EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);
const PLACEHOLDER_LAST_OPENED = new Date(0).toISOString();
const BLOB_REVOKE_DELAY_MS = 60_000;

export function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

export async function openExternalUrl(url: string): Promise<void> {
  try {
    const parsed = new URL(url);
    if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) return;
  } catch {
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export async function saveBlobToDisk(filename: string, blob: Blob): Promise<void> {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), BLOB_REVOKE_DELAY_MS);
}

export function createLocalStoragePrefsApi(options: {
  storageKey: string;
  defaultTabsEnabled: boolean;
  legacySettingsKey?: string;
}): HostPrefsApi {
  const { storageKey, defaultTabsEnabled, legacySettingsKey } = options;

  function readStored(): { locale?: string; tabsEnabled?: boolean; theme?: unknown } | null {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) return JSON.parse(raw) as { locale?: string; tabsEnabled?: boolean; theme?: unknown };
      if (legacySettingsKey) {
        const legacyRaw = localStorage.getItem(legacySettingsKey);
        if (legacyRaw) {
          const legacy = JSON.parse(legacyRaw) as { locale?: string };
          if (legacy.locale) {
            localStorage.setItem(storageKey, JSON.stringify({ locale: legacy.locale }));
          }
          localStorage.removeItem(legacySettingsKey);
          return { locale: legacy.locale };
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  return {
    async getPrefs() {
      const stored = readStored();
      return {
        locale: stored?.locale ?? "zh-CN",
        tabsEnabled: stored?.tabsEnabled ?? defaultTabsEnabled,
        theme: normalizeThemeMode(stored?.theme),
      };
    },
    async savePrefs(prefs) {
      try {
        let current: Record<string, unknown> = {};
        const raw = localStorage.getItem(storageKey);
        if (raw) {
          try {
            const parsed: unknown = JSON.parse(raw);
            if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
              current = parsed as Record<string, unknown>;
            }
          } catch {
            current = {};
          }
        }
        const next: Record<string, unknown> = {
          ...current,
          locale: prefs.locale,
          tabsEnabled: prefs.tabsEnabled,
        };
        if (prefs.theme !== undefined) {
          next.theme = normalizeThemeMode(prefs.theme);
        }
        localStorage.setItem(storageKey, JSON.stringify(next));
        return true;
      } catch {
        return false;
      }
    },
  };
}

export function createLocalStorageLastActiveApi(
  storageKey: string,
): Pick<
  ProjectSessionHostApi,
  "getLastActiveProject" | "setLastActiveProject" | "clearLastActiveProject"
> {
  return {
    async setLastActiveProject(projectId: string) {
      try {
        localStorage.setItem(storageKey, projectId);
      } catch {
        void 0;
      }
    },
    async getLastActiveProject() {
      try {
        return localStorage.getItem(storageKey);
      } catch {
        return null;
      }
    },
    async clearLastActiveProject() {
      try {
        localStorage.removeItem(storageKey);
      } catch {
        void 0;
      }
    },
  };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

export async function restoreProjectsViaRpc(
  client: RpcClient,
  options?: { fallbackOnInfoError?: boolean; timeoutMs?: number },
): Promise<RestoredProject[]> {
  const typed = createTypedRpcClient(client);
  const run = async (): Promise<RestoredProject[]> => {
    const entries = await typed.call("connection.projects");
    if (entries.length === 0) return [];
    const infos = await Promise.allSettled(
      entries.map((entry) => typed.call("connection.projectInfo", { projectId: entry.id })),
    );
    const restored: RestoredProject[] = [];
    infos.forEach((result, index) => {
      const entry = entries[index];
      if (result.status === "fulfilled") {
        restored.push({
          id: result.value.id,
          path: result.value.rootPath,
          name: result.value.name,
          lastOpened: result.value.lastOpened ?? entry.lastOpened ?? PLACEHOLDER_LAST_OPENED,
        });
      } else if (options?.fallbackOnInfoError) {
        restored.push({
          id: entry.id,
          path: "",
          name: entry.name,
          lastOpened: entry.lastOpened ?? PLACEHOLDER_LAST_OPENED,
        });
      }
    });
    return restored;
  };
  return options?.timeoutMs !== undefined
    ? withTimeout(
        run(),
        options.timeoutMs,
        `connection.projects: request timed out (${Math.round(options.timeoutMs / 1000)}s)`,
      )
    : run();
}
