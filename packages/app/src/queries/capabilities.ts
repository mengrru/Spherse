import { useCallback, useContext, useSyncExternalStore } from "react";
import { hashKey, QueryClientContext, type QueryClient } from "@tanstack/react-query";
import type { ConnectionCapabilitiesResponse } from "@spherse/contracts";
import type { GlobalApiClient } from "../lib/api";
import { matchesRuntimeCapabilities } from "../lib/feature-registry";
import { queryClient } from "./client";
import { connectionQueryKeys } from "./keys";

interface ParsedCapabilities {
  readonly app: ReadonlySet<string>;
  readonly byProject: ReadonlyMap<string, ReadonlySet<string>>;
}

const CAPABILITIES_QUERY_HASH = hashKey(connectionQueryKeys.capabilities());
const parsedCache = new WeakMap<ConnectionCapabilitiesResponse, ParsedCapabilities>();

const NOOP_SUBSCRIBE = () => () => {};
const ALWAYS_TRUE = () => true;
const ALWAYS_FALSE = () => false;
const ALWAYS_NULL = () => null;

const DEFAULT_PREFETCH_TIMEOUT_MS = 1500;

function ensureInfiniteGcTime(client: QueryClient): void {
  const key = connectionQueryKeys.capabilities();
  if (client.getQueryDefaults(key).gcTime !== Number.POSITIVE_INFINITY) {
    client.setQueryDefaults(key, { gcTime: Number.POSITIVE_INFINITY });
  }
}

function parseCapabilities(data: ConnectionCapabilitiesResponse): ParsedCapabilities {
  const cached = parsedCache.get(data);
  if (cached) return cached;
  const app = new Set(data.app);
  const byProject = new Map<string, ReadonlySet<string>>();
  for (const project of data.projects) {
    byProject.set(project.projectId, new Set([...data.app, ...project.methods]));
  }
  const parsed: ParsedCapabilities = { app, byProject };
  parsedCache.set(data, parsed);
  return parsed;
}

export function resolveRuntimeCapabilities(
  data: ConnectionCapabilitiesResponse | undefined,
  projectId?: string | null,
): ReadonlySet<string> | null {
  if (!data) return null;
  const parsed = parseCapabilities(data);
  if (!projectId) return parsed.app;
  return parsed.byProject.get(projectId) ?? parsed.app;
}

export function hasProjectCapabilities(
  data: ConnectionCapabilitiesResponse | undefined,
  projectId: string,
): boolean {
  if (!data) return false;
  return parseCapabilities(data).byProject.has(projectId);
}

export function setConnectionCapabilities(
  client: QueryClient,
  data: ConnectionCapabilitiesResponse,
): void {
  ensureInfiniteGcTime(client);
  client.setQueryData(connectionQueryKeys.capabilities(), data);
}

export function clearConnectionCapabilities(client: QueryClient): void {
  client.removeQueries({ queryKey: connectionQueryKeys.capabilities() });
}

export async function prefetchConnectionCapabilities(
  apiClient: Pick<GlobalApiClient, "getConnectionCapabilities">,
  client: QueryClient,
  timeoutMs = DEFAULT_PREFETCH_TIMEOUT_MS,
): Promise<void> {
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fetchPromise = apiClient
    .getConnectionCapabilities()
    .then((data) => {
      if (!timedOut) {
        setConnectionCapabilities(client, data);
      }
    })
    .catch(() => {});

  const timeoutPromise = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve();
    }, timeoutMs);
  });

  try {
    await Promise.race([fetchPromise, timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function getRuntimeCapabilities(
  projectId?: string | null,
  client: QueryClient = queryClient,
): ReadonlySet<string> | null {
  const data = client.getQueryData<ConnectionCapabilitiesResponse>(
    connectionQueryKeys.capabilities(),
  );
  return resolveRuntimeCapabilities(data, projectId);
}

export function useHasRuntimeCapabilities(
  required: readonly string[] | undefined,
  projectId?: string | null,
): boolean {
  const client = useContext(QueryClientContext);
  const needsRuntime = required !== undefined && required.length > 0;
  const active = needsRuntime && client != null;

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!active || !client) return () => {};
      ensureInfiniteGcTime(client);
      return client.getQueryCache().subscribe((event) => {
        if (event.query.queryHash !== CAPABILITIES_QUERY_HASH) return;
        if (event.type === "added" || event.type === "updated" || event.type === "removed") {
          onStoreChange();
        }
      });
    },
    [active, client],
  );

  const getSnapshot = useCallback((): boolean => {
    if (!needsRuntime) return true;
    if (!client) return false;
    const caps = getRuntimeCapabilities(projectId, client);
    return matchesRuntimeCapabilities(required, caps);
  }, [needsRuntime, client, projectId, required]);

  return useSyncExternalStore(
    active ? subscribe : NOOP_SUBSCRIBE,
    active ? getSnapshot : needsRuntime ? ALWAYS_FALSE : ALWAYS_TRUE,
    needsRuntime ? ALWAYS_FALSE : ALWAYS_TRUE,
  );
}

export function useRuntimeCapabilities(projectId?: string | null): ReadonlySet<string> | null {
  const client = useContext(QueryClientContext);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!client) return () => {};
      ensureInfiniteGcTime(client);
      return client.getQueryCache().subscribe((event) => {
        if (event.query.queryHash !== CAPABILITIES_QUERY_HASH) return;
        if (event.type === "added" || event.type === "updated" || event.type === "removed") {
          onStoreChange();
        }
      });
    },
    [client],
  );

  const getSnapshot = useCallback(
    () => (client ? getRuntimeCapabilities(projectId, client) : null),
    [client, projectId],
  );

  return useSyncExternalStore(
    client ? subscribe : NOOP_SUBSCRIBE,
    client ? getSnapshot : ALWAYS_NULL,
    ALWAYS_NULL,
  );
}
