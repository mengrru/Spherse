import { useCallback, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ConnectionCapabilitiesResponse } from "@spherse/contracts";
import { useGlobalApiClient } from "../lib/use-connection";
import { useAppStore } from "../stores/app-store";
import { useBusStore } from "../stores/bus-store";
import { connectionQueryKeys } from "../queries/keys";
import {
  clearConnectionCapabilities,
  hasProjectCapabilities,
  setConnectionCapabilities,
} from "../queries/capabilities";

export function ConnectionCapabilitiesBridge() {
  const baseUrl = useAppStore((s) => s.connection.baseUrl);
  const accessToken = useAppStore((s) => s.connection.accessToken);
  const projectsKey = useAppStore((s) => Array.from(s.projects.keys()).sort().join("\0"));
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const resumedAt = useBusStore((s) => s.resumedAt);
  const globalClient = useGlobalApiClient();
  const queryClient = useQueryClient();

  const connKey = `${baseUrl}\0${accessToken ?? ""}`;
  const requestIdRef = useRef(0);
  const prevConnKeyRef = useRef<string | null>(null);
  const prevProjectsKeyRef = useRef<string | null>(null);
  const prevResumedAtRef = useRef<number | null>(resumedAt);

  const fetchCapabilities = useCallback(() => {
    if (!globalClient) return;
    const requestId = ++requestIdRef.current;
    void globalClient
      .getConnectionCapabilities()
      .then((data) => {
        if (requestId !== requestIdRef.current) return;
        setConnectionCapabilities(queryClient, data);
      })
      .catch(() => {});
  }, [globalClient, queryClient]);

  useEffect(() => {
    return () => {
      requestIdRef.current += 1;
      prevConnKeyRef.current = null;
      prevProjectsKeyRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (connKey !== prevConnKeyRef.current) {
      prevConnKeyRef.current = connKey;
      prevProjectsKeyRef.current = projectsKey;
      requestIdRef.current += 1;
      clearConnectionCapabilities(queryClient);
      fetchCapabilities();
      return;
    }

    if (projectsKey !== prevProjectsKeyRef.current) {
      prevProjectsKeyRef.current = projectsKey;
      fetchCapabilities();
      return;
    }

    if (globalClient && activeProjectId) {
      const cached = queryClient.getQueryData<ConnectionCapabilitiesResponse>(
        connectionQueryKeys.capabilities(),
      );
      if (cached && !hasProjectCapabilities(cached, activeProjectId)) {
        fetchCapabilities();
      }
    }
  }, [connKey, projectsKey, activeProjectId, globalClient, queryClient, fetchCapabilities]);

  useEffect(() => {
    const prev = prevResumedAtRef.current;
    prevResumedAtRef.current = resumedAt;
    if (prev !== null && resumedAt !== null && resumedAt !== prev) {
      fetchCapabilities();
    }
  }, [resumedAt, fetchCapabilities]);

  return null;
}
