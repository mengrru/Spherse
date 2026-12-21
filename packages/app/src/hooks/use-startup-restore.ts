import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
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
}

interface RunRestoreOptions {
  initialGate: boolean;
  reconnectFirst: boolean;
  isRetry: boolean;
}

export function useStartupRestore({ resolveProjectRoute }: UseStartupRestoreOptions) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const bridge = useHostBridge();
  const restoreProjects = useAppStore((state) => state.restoreProjects);
  const locale = useSettingsStore((state) => state.locale);
  const [retrying, setRetrying] = useState(false);

  const mountedRef = useRef(true);
  const restoreGenRef = useRef(0);
  const inFlightRef = useRef(false);
  const resolveProjectRouteRef = useRef(resolveProjectRoute);

  useEffect(() => {
    resolveProjectRouteRef.current = resolveProjectRoute;
  }, [resolveProjectRoute]);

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
      const trackRetrying =
        isRetry || (!initialGate && useAppStore.getState().restoreError !== null);
      inFlightRef.current = true;
      if (trackRetrying) setRetrying(true);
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
          onBeforeReady: prefetchCaps,
        });
        if (!mountedRef.current || gen !== restoreGenRef.current) return;
        if (!initialGate && useBusStore.getState().status === "idle") {
          void useBusStore.getState().init(bridge);
        }
        const hash = window.location.hash.replace(/^#/, "") || "/";
        if (!projectId) {
          if (bridge.startup?.redirectMissingProjectToIndex && !isIndexRoute(hash)) {
            navigate("/", { replace: true });
          }
          return;
        }
        if (hash.startsWith("/project/") || hash.startsWith("/?")) return;
        const project = useAppStore.getState().projects.get(projectId);
        navigate(resolveProjectRouteRef.current(projectId, project?.lastRoute), { replace: true });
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

  return { retrying, retryRestore };
}
