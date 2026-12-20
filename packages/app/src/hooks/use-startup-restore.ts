import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { matchPath, resolvePath, useLocation, useNavigate } from "react-router";
import { DEFAULT_LOCALE, translate } from "@spherse/i18n";
import { toast } from "sonner";
import { useHostBridge } from "../context/host-bridge-context";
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
const PENDING_AUTO_ROUTE_FALLBACK_MS = 500;

interface UseStartupRestoreOptions {
  resolveProjectRoute: (projectId: string, lastRoute?: string) => string;
}

interface RunRestoreOptions {
  initialGate: boolean;
  reconnectFirst: boolean;
  isRetry: boolean;
}

interface RouteSnapshot {
  readonly pathname: string;
  readonly search: string;
}

function normalizePathname(path: string): string {
  const resolved = resolvePath(path || "/").pathname;
  const trimmed = resolved.replace(/\/+$/, "");
  return trimmed || "/";
}

function isProjectPathname(pathname: string): boolean {
  return matchPath("/project/:projectId/*", pathname) !== null;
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
  location: RouteSnapshot;
  restored: RestoredProjectsSnapshot;
  redirectMissingProjectToIndex: boolean;
  resolveProjectRoute: (projectId: string, lastRoute?: string) => string;
}): string | null {
  const { location, restored, redirectMissingProjectToIndex, resolveProjectRoute } = options;
  const normalizedPath = normalizePathname(location.pathname);
  if (!restored.activeProjectId) {
    if (redirectMissingProjectToIndex && normalizedPath !== "/") {
      return "/";
    }
    return null;
  }
  if (isProjectPathname(normalizedPath) || (normalizedPath === "/" && location.search !== "")) {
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
  const currentPathname = normalizePathname(location.pathname);
  const locationRef = useRef<RouteSnapshot>({
    pathname: currentPathname,
    search: location.search,
  });

  useEffect(() => {
    resolveProjectRouteRef.current = resolveProjectRoute;
  }, [resolveProjectRoute]);

  useEffect(() => {
    locationRef.current = { pathname: currentPathname, search: location.search };
    if (pendingFromPathname !== null && currentPathname !== pendingFromPathname) {
      setPendingFromPathname(null);
    }
  }, [currentPathname, location.search, pendingFromPathname]);

  useEffect(() => {
    if (pendingFromPathname === null) return;
    const timer = setTimeout(() => {
      setPendingFromPathname(null);
    }, PENDING_AUTO_ROUTE_FALLBACK_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [pendingFromPathname]);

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
      try {
        await restoreProjects(bridge, {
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
            const initialLocation = locationRef.current;
            const initialTarget = resolveStartupTargetRoute({
              location: initialLocation,
              restored,
              redirectMissingProjectToIndex: Boolean(bridge.startup?.redirectMissingProjectToIndex),
              resolveProjectRoute: resolveProjectRouteRef.current,
            });
            const preloadTarget =
              initialTarget ??
              (isProjectPathname(initialLocation.pathname) ? initialLocation.pathname : null);
            await Promise.all([
              prefetchCaps(conn),
              preloadTarget ? preloadRouteWithTimeout(preloadTarget) : Promise.resolve(),
            ]);
            if (!mountedRef.current || gen !== restoreGenRef.current) return;
            const liveLocation = locationRef.current;
            const targetRoute = resolveStartupTargetRoute({
              location: liveLocation,
              restored,
              redirectMissingProjectToIndex: Boolean(bridge.startup?.redirectMissingProjectToIndex),
              resolveProjectRoute: resolveProjectRouteRef.current,
            });
            if (!targetRoute) return;
            const targetPathname = normalizePathname(targetRoute);
            const fromPathname = liveLocation.pathname;
            const shouldGate = (initialGate || trackRetrying) && fromPathname !== targetPathname;
            if (shouldGate) {
              setPendingFromPathname(fromPathname);
            }
            try {
              await Promise.resolve(navigate(targetRoute, { replace: true }));
            } catch {
              if (mountedRef.current && gen === restoreGenRef.current) {
                setPendingFromPathname(null);
              }
            }
          },
        });
        if (!mountedRef.current || gen !== restoreGenRef.current) return;
        if (!initialGate) {
          void useBusStore.getState().init(bridge);
        }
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
        if (bridge.startup?.redirectMissingProjectToIndex && locationRef.current.pathname !== "/") {
          void Promise.resolve(navigate("/", { replace: true })).catch(() => {});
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
        const match = matchPath("/project/:projectId/*", locationRef.current.pathname);
        const routeProjectId = match?.params.projectId;
        if (routeProjectId && !state.projects.has(routeProjectId)) {
          if (state.activeProjectId) {
            void Promise.resolve(navigate(`/project/${state.activeProjectId}`, { replace: true })).catch(() => {});
          } else {
            void Promise.resolve(navigate("/", { replace: true })).catch(() => {});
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
