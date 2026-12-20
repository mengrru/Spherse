import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router";
import { DEFAULT_LOCALE, translate } from "@spherse/i18n";
import { toast } from "sonner";
import { useHostBridge } from "../context/host-bridge-context";
import { isIndexRoute } from "../lib/route-params";
import { createRpcGlobalApiClient } from "../lib/rpc/api-adapter";
import { getSharedRpcClient } from "../lib/rpc/shared";
import { prefetchConnectionCapabilities } from "../queries/capabilities";
import { preloadRouteForPath } from "../route-preload";
import {
  useAppStore,
  type ConnectionConfig,
  type RestoredProjectsSnapshot,
} from "../stores/app-store";
import { useBusStore } from "../stores/bus-store";
import { useSettingsStore } from "../stores/settings-store";
import { useReconnectedSync } from "./useReconnectedSync";

const ROUTE_PRELOAD_TIMEOUT_MS = 1_500;

interface UseStartupRestoreOptions {
  resolveProjectRoute: (projectId: string, lastRoute?: string) => string;
}

interface RunRestoreOptions {
  initialGate: boolean;
  reconnectFirst: boolean;
  isRetry: boolean;
}

function normalizePathname(path: string): string {
  const withoutQuery = path.split(/[?#]/, 1)[0] || "/";
  const trimmed = withoutQuery.replace(/\/+$/, "");
  return trimmed || "/";
}

function preloadRouteWithTimeout(route: string, timeoutMs = ROUTE_PRELOAD_TIMEOUT_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  return Promise.race([preloadRouteForPath(route).catch(() => {}), timeoutPromise]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function resolveStartupTargetRoute(options: {
  hash: string;
  restored: RestoredProjectsSnapshot;
  redirectMissingProjectToIndex: boolean;
  resolveProjectRoute: (projectId: string, lastRoute?: string) => string;
}): string | null {
  const { hash, restored, redirectMissingProjectToIndex, resolveProjectRoute } = options;
  if (!restored.activeProjectId) {
    if (redirectMissingProjectToIndex && !isIndexRoute(hash)) {
      return "/";
    }
    return null;
  }
  if (hash.startsWith("/project/") || hash.startsWith("/?")) {
    return null;
  }
  const project = restored.projects.get(restored.activeProjectId);
  return resolveProjectRoute(restored.activeProjectId, project?.lastRoute);
}

export function useStartupRestore({ resolveProjectRoute }: UseStartupRestoreOptions) {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const bridge = useHostBridge();
  const restoreProjects = useAppStore((state) => state.restoreProjects);
  const locale = useSettingsStore((state) => state.locale);
  const [retrying, setRetrying] = useState(false);
  const [pendingFromPathname, setPendingFromPathname] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const restoreGenRef = useRef(0);
  const inFlightRef = useRef(false);
  const resolveProjectRouteRef = useRef(resolveProjectRoute);
  const locationPathnameRef = useRef(normalizePathname(location.pathname));

  useEffect(() => {
    resolveProjectRouteRef.current = resolveProjectRoute;
  }, [resolveProjectRoute]);

  const currentPathname = normalizePathname(location.pathname);
  useEffect(() => {
    locationPathnameRef.current = currentPathname;
    if (pendingFromPathname !== null && currentPathname !== pendingFromPathname) {
      setPendingFromPathname(null);
    }
  }, [currentPathname, pendingFromPathname]);

  const prefetchCaps = useCallback(
    (conn: ConnectionConfig) => {
      if (!conn.baseUrl) return Promise.resolve();
      const rpcClient = getSharedRpcClient(conn.baseUrl, () => {
        const live = useAppStore.getState().connection;
        return live.baseUrl === conn.baseUrl ? live.accessToken : conn.accessToken;
      });
      const globalClient = createRpcGlobalApiClient(conn.baseUrl, conn.accessToken, rpcClient);
      return prefetchConnectionCapabilities(globalClient, queryClient);
    },
    [queryClient],
  );

  const runRestore = useCallback(
    async ({ initialGate, reconnectFirst, isRetry }: RunRestoreOptions) => {
      const gen = ++restoreGenRef.current;
      const isRuntimeRecovery = bridge.startup?.restoreFailureNotice === "runtime-recovery";
      const trackRetrying = isRetry || (!initialGate && useAppStore.getState().restoreError !== null);
      inFlightRef.current = true;
      if (initialGate) setPendingFromPathname(null);
      if (trackRetrying) setRetrying(true);
      let navigatedBeforeReady = false;
      try {
        const projectId = await restoreProjects(bridge, {
          initialGate,
          recordRestoreError: isRuntimeRecovery,
          ...(reconnectFirst
            ? {
                onBeforeRestore: async (conn: ConnectionConfig) => {
                  const rpcClient = getSharedRpcClient(conn.baseUrl, () => {
                    const live = useAppStore.getState().connection;
                    return live.baseUrl === conn.baseUrl ? live.accessToken : conn.accessToken;
                  });
                  await rpcClient.reconnect();
                },
              }
            : {}),
          onBeforeReady: async (conn, restored) => {
            const hash = window.location.hash.replace(/^#/, "") || "/";
            const targetRoute = resolveStartupTargetRoute({
              hash,
              restored,
              redirectMissingProjectToIndex: Boolean(bridge.startup?.redirectMissingProjectToIndex),
              resolveProjectRoute: resolveProjectRouteRef.current,
            });
            const preloadTarget = targetRoute ?? (hash.startsWith("/project/") ? hash : null);
            await Promise.all([
              prefetchCaps(conn),
              preloadTarget ? preloadRouteWithTimeout(preloadTarget) : Promise.resolve(),
            ]);
            if (!mountedRef.current || gen !== restoreGenRef.current || !targetRoute) return;
            const targetPathname = normalizePathname(targetRoute);
            if (initialGate && locationPathnameRef.current !== targetPathname) {
              setPendingFromPathname(locationPathnameRef.current);
            }
            navigatedBeforeReady = true;
            void Promise.resolve(navigate(targetRoute, { replace: true }));
          },
        });
        if (!mountedRef.current || gen !== restoreGenRef.current) return;
        if (!initialGate) {
          void useBusStore.getState().init(bridge);
        }
        if (navigatedBeforeReady) return;
        const hash = window.location.hash.replace(/^#/, "") || "/";
        if (!projectId) {
          if (bridge.startup?.redirectMissingProjectToIndex && !isIndexRoute(hash)) {
            const fromPathname = locationPathnameRef.current;
            if (initialGate && fromPathname !== "/") {
              setPendingFromPathname(fromPathname);
            }
            navigate("/", { replace: true });
          }
          return;
        }
        if (hash.startsWith("/project/") || hash.startsWith("/?")) return;
        const project = useAppStore.getState().projects.get(projectId);
        navigate(resolveProjectRouteRef.current(projectId, project?.lastRoute), { replace: true });
      } catch (err: unknown) {
        if (!mountedRef.current || gen !== restoreGenRef.current) return;
        setPendingFromPathname(null);
        console.warn("[app] startup project restore failed:", err);
        const notice = bridge.startup?.restoreFailureNotice;
        if (notice === "runtime-recovery") {
          return;
        }
        if (notice) {
          const currentLocale = useSettingsStore.getState().locale ?? DEFAULT_LOCALE;
          if (notice === "connect-failed") {
            toast.error(
              translate(currentLocale, "mobile-connect.connectFailed", {
                error: (err as Error).message,
              }),
            );
          } else {
            toast.error(translate(currentLocale, "onboarding.error.unexpected"));
          }
        }
        const hash = window.location.hash.replace(/^#/, "") || "/";
        if (bridge.startup?.redirectMissingProjectToIndex && !isIndexRoute(hash)) {
          navigate("/", { replace: true });
        }
      } finally {
        if (gen === restoreGenRef.current) {
          inFlightRef.current = false;
          if (mountedRef.current && trackRetrying) {
            setRetrying(false);
          }
        }
      }
    },
    [bridge, navigate, prefetchCaps, restoreProjects],
  );

  useEffect(() => {
    mountedRef.current = true;
    void runRestore({ initialGate: true, reconnectFirst: false, isRetry: false });
    void useBusStore.getState().init(bridge);
    return () => {
      mountedRef.current = false;
      restoreGenRef.current += 1;
      inFlightRef.current = false;
    };
  }, [bridge, runRestore]);

  useReconnectedSync(() => {
    if (inFlightRef.current) return;
    if (useAppStore.getState().restoreError !== null) {
      void runRestore({ initialGate: false, reconnectFirst: false, isRetry: false });
      return;
    }
    void useAppStore
      .getState()
      .refreshProjects(bridge)
      .then(() => {
        const state = useAppStore.getState();
        const match = window.location.hash.replace(/^#/, "").match(/^\/project\/([^/]+)/);
        const routeProjectId = match?.[1];
        if (routeProjectId && !state.projects.has(routeProjectId)) {
          if (state.activeProjectId) {
            navigate(`/project/${state.activeProjectId}`, { replace: true });
          } else {
            navigate("/", { replace: true });
          }
        }
      })
      .catch((err: unknown) => {
        console.warn("[app] resume project refresh failed:", err);
        toast.error(translate(locale ?? DEFAULT_LOCALE, "app.resumeSyncFailed"));
      });
  });

  const retryRestore = useCallback(() => {
    if (inFlightRef.current) return;
    void runRestore({ initialGate: false, reconnectFirst: true, isRetry: true });
  }, [runRestore]);

  const awaitingAutoRoute =
    pendingFromPathname !== null && currentPathname === pendingFromPathname;

  return { retrying, retryRestore, awaitingAutoRoute };
}
