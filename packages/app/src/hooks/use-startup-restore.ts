import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { matchPath, useLocation, useNavigate, type Location } from "react-router";
import { DEFAULT_LOCALE, translate } from "@spherse/i18n";
import { toast } from "sonner";
import { useHostBridge } from "../context/host-bridge-context";
import { isIndexRoute } from "../lib/route-params";
import { createRpcGlobalApiClient } from "../lib/rpc/api-adapter";
import { getSharedRpcClient } from "../lib/rpc/shared";
import { prefetchConnectionCapabilities } from "../queries/capabilities";
import { useAppStore, type ConnectionConfig } from "../stores/app-store";
import { useBusStore } from "../stores/bus-store";
import { useSettingsStore } from "../stores/settings-store";
import { useReconnectedSync } from "./useReconnectedSync";

interface UseStartupRestoreOptions {
  resolveProjectRoute: (projectId: string, lastRoute?: string) => string;
  preloadRoute?: (routePath: string) => Promise<void>;
}

interface RunRestoreOptions {
  initialGate: boolean;
  reconnectFirst: boolean;
  isRetry: boolean;
}

export function useStartupRestore({
  resolveProjectRoute,
  preloadRoute,
}: UseStartupRestoreOptions) {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const bridge = useHostBridge();
  const restoreProjects = useAppStore((state) => state.restoreProjects);
  const [retrying, setRetrying] = useState(false);
  const [pendingFromLocation, setPendingFromLocation] = useState<Location | null>(null);

  const mountedRef = useRef(true);
  const restoreGenRef = useRef(0);
  const inFlightRef = useRef(false);
  const locationRef = useRef(location);
  const resolveProjectRouteRef = useRef(resolveProjectRoute);
  const preloadRouteRef = useRef(preloadRoute);

  useLayoutEffect(() => {
    locationRef.current = location;
  }, [location]);

  useLayoutEffect(() => {
    resolveProjectRouteRef.current = resolveProjectRoute;
    preloadRouteRef.current = preloadRoute;
  }, [resolveProjectRoute, preloadRoute]);

  useEffect(() => {
    if (pendingFromLocation !== null && location !== pendingFromLocation) {
      setPendingFromLocation(null);
    }
  }, [location, pendingFromLocation]);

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

  const navigateWithGate = useCallback(
    async (targetRoute: string) => {
      const fromLocation = locationRef.current;
      setPendingFromLocation(fromLocation);
      try {
        await navigate(targetRoute, { replace: true });
      } catch {
        setPendingFromLocation(null);
      }
    },
    [navigate],
  );

  const runRestore = useCallback(
    async ({ initialGate, reconnectFirst, isRetry }: RunRestoreOptions) => {
      const gen = ++restoreGenRef.current;
      const isRuntimeRecovery = bridge.startup?.restoreFailureNotice === "runtime-recovery";
      const trackRetrying =
        isRetry || (!initialGate && useAppStore.getState().restoreError !== null);
      inFlightRef.current = true;
      setPendingFromLocation(null);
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
          onBeforeReady: async (conn, { activeProjectId, projects }) => {
            const currentLocation = locationRef.current;
            const currentPath = `${currentLocation.pathname}${currentLocation.search}`;
            let targetRoute: string | null = null;
            if (activeProjectId) {
              const hasProjectRoute = Boolean(
                matchPath("/project/:projectId/*", currentLocation.pathname),
              );
              const hasIndexQuery =
                currentLocation.pathname === "/" && currentLocation.search !== "";
              if (!hasProjectRoute && !hasIndexQuery) {
                targetRoute = resolveProjectRouteRef.current(
                  activeProjectId,
                  projects.get(activeProjectId)?.lastRoute,
                );
              }
            } else if (bridge.startup?.redirectMissingProjectToIndex && !isIndexRoute(currentPath)) {
              targetRoute = "/";
            }
            const effectiveRoute = targetRoute ?? currentPath;
            await Promise.all([
              prefetchCaps(conn).catch(() => {}),
              preloadRouteRef.current?.(effectiveRoute).catch(() => {}),
            ]);
            if (!mountedRef.current || gen !== restoreGenRef.current) return;
            if (targetRoute !== null) {
              await navigateWithGate(targetRoute);
            }
          },
          onBeforeError: async () => {
            if (!mountedRef.current || gen !== restoreGenRef.current) return;
            const currentPath = `${locationRef.current.pathname}${locationRef.current.search}`;
            if (bridge.startup?.redirectMissingProjectToIndex && !isIndexRoute(currentPath)) {
              await navigateWithGate("/");
            }
          },
        });
        if (!mountedRef.current || gen !== restoreGenRef.current) return;
        if (!initialGate && useBusStore.getState().status === "idle") {
          void useBusStore.getState().init(bridge);
        }
      } catch (err: unknown) {
        if (!mountedRef.current || gen !== restoreGenRef.current) return;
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
        if (!initialGate) {
          const currentPath = `${locationRef.current.pathname}${locationRef.current.search}`;
          if (bridge.startup?.redirectMissingProjectToIndex && !isIndexRoute(currentPath)) {
            navigate("/", { replace: true });
          }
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
    [bridge, navigate, navigateWithGate, prefetchCaps, restoreProjects],
  );

  useEffect(() => {
    mountedRef.current = true;
    void runRestore({ initialGate: true, reconnectFirst: false, isRetry: false });
    void useBusStore.getState().init(bridge);
    return () => {
      mountedRef.current = false;
      restoreGenRef.current += 1;
      inFlightRef.current = false;
      setPendingFromLocation(null);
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
        const routeProjectId = matchPath(
          "/project/:projectId/*",
          locationRef.current.pathname,
        )?.params.projectId;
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
        toast.error(
          translate(useSettingsStore.getState().locale ?? DEFAULT_LOCALE, "app.resumeSyncFailed"),
        );
      });
  });

  const retryRestore = useCallback(() => {
    if (inFlightRef.current) return;
    void runRestore({ initialGate: false, reconnectFirst: true, isRetry: true });
  }, [runRestore]);

  const pendingNavigation =
    pendingFromLocation !== null && location === pendingFromLocation;

  return { retrying, pendingNavigation, retryRestore };
}
