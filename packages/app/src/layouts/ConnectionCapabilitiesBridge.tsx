import { useCallback, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { RpcErrorCode, type ConnectionCapabilitiesResponse } from "@spherse/contracts";
import { RpcCallError } from "@spherse/rpc";
import { ApiError } from "../lib/api";
import { useGlobalApiClient } from "../lib/use-connection";
import { useAppStore } from "../stores/app-store";
import { useBusStore } from "../stores/bus-store";
import { connectionQueryKeys } from "../queries/keys";
import {
  clearConnectionCapabilities,
  hasProjectCapabilities,
  setConnectionCapabilities,
} from "../queries/capabilities";

const INITIAL_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
const MAX_RETRY_ATTEMPTS = 5;

function isMethodNotFoundError(err: unknown): boolean {
  if (err instanceof ApiError && err.rpcCode === RpcErrorCode.MethodNotFound) return true;
  if (err instanceof RpcCallError && err.code === RpcErrorCode.MethodNotFound) return true;
  return false;
}

export function ConnectionCapabilitiesBridge() {
  const baseUrl = useAppStore((s) => s.connection.baseUrl);
  const accessToken = useAppStore((s) => s.connection.accessToken);
  const projectsKey = useAppStore((s) => Array.from(s.projects.keys()).sort().join("\0"));
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const hasRestoreError = useAppStore((s) => s.restoreError !== null);
  const resumedAt = useBusStore((s) => s.resumedAt);
  const globalClient = useGlobalApiClient();
  const queryClient = useQueryClient();

  const connKey = `${baseUrl}\0${accessToken ?? ""}`;
  const requestIdRef = useRef(0);
  const prevBaseUrlRef = useRef<string | null>(null);
  const prevConnKeyRef = useRef<string | null>(null);
  const prevProjectsKeyRef = useRef<string | null>(null);
  const prevResumedAtRef = useRef<number | null>(resumedAt);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryAttemptRef = useRef(0);
  const inFlightRef = useRef(false);
  const unsupportedRef = useRef(false);

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const fetchCapabilities = useCallback(
    (resetRetry = true) => {
      if (!globalClient) return;
      clearRetryTimer();
      if (resetRetry) {
        retryAttemptRef.current = 0;
      }
      const requestId = ++requestIdRef.current;
      inFlightRef.current = true;
      void globalClient
        .getConnectionCapabilities()
        .then((data) => {
          if (requestId !== requestIdRef.current) return;
          inFlightRef.current = false;
          retryAttemptRef.current = 0;
          unsupportedRef.current = false;
          setConnectionCapabilities(queryClient, data);
        })
        .catch((err: unknown) => {
          if (requestId !== requestIdRef.current) return;
          inFlightRef.current = false;
          if (isMethodNotFoundError(err)) {
            unsupportedRef.current = true;
            return;
          }
          if (retryAttemptRef.current >= MAX_RETRY_ATTEMPTS) return;
          const delay = Math.min(MAX_RETRY_MS, INITIAL_RETRY_MS * 2 ** retryAttemptRef.current);
          retryAttemptRef.current += 1;
          retryTimerRef.current = setTimeout(() => {
            retryTimerRef.current = null;
            if (requestId !== requestIdRef.current) return;
            fetchCapabilities(false);
          }, delay);
        });
    },
    [globalClient, queryClient, clearRetryTimer],
  );

  useEffect(() => {
    return () => {
      requestIdRef.current += 1;
      clearRetryTimer();
      prevBaseUrlRef.current = null;
      prevConnKeyRef.current = null;
      prevProjectsKeyRef.current = null;
      inFlightRef.current = false;
      retryAttemptRef.current = 0;
      unsupportedRef.current = false;
    };
  }, [clearRetryTimer]);

  useEffect(() => {
    if (hasRestoreError) {
      clearRetryTimer();
      requestIdRef.current += 1;
      inFlightRef.current = false;
      return;
    }
    if (connKey !== prevConnKeyRef.current) {
      const prevBaseUrl = prevBaseUrlRef.current;
      const isInitialMount = prevConnKeyRef.current === null;
      prevBaseUrlRef.current = baseUrl;
      prevConnKeyRef.current = connKey;
      prevProjectsKeyRef.current = projectsKey;
      clearRetryTimer();
      retryAttemptRef.current = 0;
      unsupportedRef.current = false;
      requestIdRef.current += 1;

      if (!baseUrl) {
        inFlightRef.current = false;
        clearConnectionCapabilities(queryClient);
        return;
      }

      if (!isInitialMount && prevBaseUrl !== baseUrl) {
        inFlightRef.current = false;
        clearConnectionCapabilities(queryClient);
      }

      if (isInitialMount) {
        const cached = queryClient.getQueryData<ConnectionCapabilitiesResponse>(
          connectionQueryKeys.capabilities(),
        );
        const projectIds = projectsKey ? projectsKey.split("\0") : [];
        if (cached && projectIds.every((id) => hasProjectCapabilities(cached, id))) {
          return;
        }
      }

      fetchCapabilities(true);
      return;
    }

    if (projectsKey !== prevProjectsKeyRef.current) {
      prevProjectsKeyRef.current = projectsKey;
      if (!unsupportedRef.current) {
        fetchCapabilities(true);
      }
      return;
    }

    if (globalClient && !unsupportedRef.current && !inFlightRef.current && retryTimerRef.current === null) {
      const cached = queryClient.getQueryData<ConnectionCapabilitiesResponse>(
        connectionQueryKeys.capabilities(),
      );
      if (!cached || (activeProjectId !== null && !hasProjectCapabilities(cached, activeProjectId))) {
        fetchCapabilities(true);
      }
    }
  }, [
    connKey,
    baseUrl,
    projectsKey,
    activeProjectId,
    hasRestoreError,
    globalClient,
    queryClient,
    fetchCapabilities,
    clearRetryTimer,
  ]);

  useEffect(() => {
    const prev = prevResumedAtRef.current;
    prevResumedAtRef.current = resumedAt;
    if (hasRestoreError || resumedAt === null || resumedAt === prev) return;
    if (prev !== null) {
      unsupportedRef.current = false;
      fetchCapabilities(true);
      return;
    }
    const cached = queryClient.getQueryData<ConnectionCapabilitiesResponse>(
      connectionQueryKeys.capabilities(),
    );
    if (!cached && !inFlightRef.current && retryTimerRef.current === null && !unsupportedRef.current) {
      fetchCapabilities(true);
    }
  }, [resumedAt, hasRestoreError, queryClient, fetchCapabilities]);

  return null;
}
